package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"runtime/debug"
	"strconv"
	"strings"
	"testing"

	"github.com/maxmind/mmdbwriter"
	"github.com/maxmind/mmdbwriter/mmdbtype"
	maxminddb "github.com/oschwald/maxminddb-golang/v2"
)

const fixtureHeader = `{"schemaVersion":"1","databaseType":"NetInfo-City","releaseId":"test-release","buildEpoch":1790000000}` + "\n"
const fixtureRecord = `{"network":"8.8.8.0/24","data":{"country":{"iso_code":"US"},"subdivisions":[{"names":{"en":"California"}}],"city":{"geoname_id":4294967295},"location":{"latitude":0,"longitude":-118.2}}}` + "\n"

func TestSharedRecordValues(t *testing.T) {
	shared := map[string]mmdbtype.DataType{}
	data := map[string]any{
		"country":      map[string]any{"iso_code": "US", "names": map[string]any{"en": "United States"}},
		"subdivisions": []any{map[string]any{"names": map[string]any{"en": "California"}}},
		"city":         map[string]any{"geoname_id": json.Number("123")},
	}
	first, err := encodeRecord(data, shared)
	if err != nil {
		t.Fatal(err)
	}
	expected, err := encode(data, "")
	if err != nil || !reflect.DeepEqual(first, expected) {
		t.Fatalf("sharing changed record values: %v %v", first, err)
	}
	data["city"] = map[string]any{"geoname_id": json.Number("456")}
	second, err := encodeRecord(data, shared)
	if err != nil || len(shared) != 2 {
		t.Fatalf("common values not reused: %v %v", shared, err)
	}
	if first["city"].(mmdbtype.Map)["geoname_id"] == second["city"].(mmdbtype.Map)["geoname_id"] {
		t.Fatal("distinct cities were conflated")
	}
	// Mutation is only used here to prove identity; production records are immutable.
	first["country"].(mmdbtype.Map)["test"] = mmdbtype.String("shared")
	first["subdivisions"].(mmdbtype.Slice)[0].(mmdbtype.Map)["test"] = mmdbtype.String("shared")
	if second["country"].(mmdbtype.Map)["test"] != mmdbtype.String("shared") ||
		second["subdivisions"].(mmdbtype.Slice)[0].(mmdbtype.Map)["test"] != mmdbtype.String("shared") {
		t.Fatal("equal subrecords were copied")
	}
	for len(shared) < sharedValueLimit {
		shared[strconv.Itoa(len(shared))] = mmdbtype.String("filler")
	}
	data["country"] = map[string]any{"iso_code": "CA"}
	uncached, err := encodeRecord(data, shared)
	if err != nil || len(shared) != sharedValueLimit || uncached["country"].(mmdbtype.Map)["iso_code"] != mmdbtype.String("CA") {
		t.Fatalf("cache bound changed output: %v", err)
	}
	if _, err := encodeRecord(map[string]any{"country": make(chan int)}, shared); err == nil {
		t.Fatal("unserializable common field accepted")
	}
	if _, err := encodeRecord(map[string]any{"country": nil}, shared); err == nil {
		t.Fatal("invalid common field accepted")
	}
}

func TestVersion(t *testing.T) {
	original := readBuildInfo
	defer func() { readBuildInfo = original }()
	info := &debug.BuildInfo{GoVersion: "go1.26.12", Deps: []*debug.Module{
		{Path: "github.com/maxmind/mmdbwriter", Version: "v1.2.0"},
		{Path: "github.com/oschwald/maxminddb-golang/v2", Version: "v2.6.0"},
	}}
	readBuildInfo = func() (*debug.BuildInfo, bool) { return info, true }
	var output bytes.Buffer
	if err := run([]string{"version"}, nil, &output); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(output.String(), `"go":"go1.26.12"`) || !strings.Contains(output.String(), `"github.com/maxmind/mmdbwriter":"v1.2.0"`) {
		t.Fatal(output.String())
	}
	if err := version(&failingWriter{}); err == nil {
		t.Fatal("version write failure ignored")
	}
	info.Deps[0].Replace = &debug.Module{Path: "local-writer"}
	if err := version(io.Discard); err == nil {
		t.Fatal("replaced dependency accepted")
	}
	readBuildInfo = func() (*debug.BuildInfo, bool) { return nil, false }
	if err := version(io.Discard); err == nil {
		t.Fatal("missing build metadata accepted")
	}
}

type failingWriter struct{ writes int }

func (w *failingWriter) Write(data []byte) (int, error) {
	if w.writes == 0 {
		return 0, errors.New("write failed")
	}
	w.writes--
	return len(data), nil
}

func fixture(t *testing.T) []byte {
	t.Helper()
	var out bytes.Buffer
	if err := build(strings.NewReader(fixtureHeader+fixtureRecord), &out); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

func TestBuildAndInspect(t *testing.T) {
	first := fixture(t)
	if !bytes.Equal(first, fixture(t)) {
		t.Fatal("non-deterministic output")
	}
	path := filepath.Join(t.TempDir(), "city.mmdb")
	if err := os.WriteFile(path, first, 0600); err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	if err := run([]string{"inspect", path}, nil, &out); err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 2 {
		t.Fatalf("unexpected network count: %s", out.String())
	}
	var row record
	if err := json.Unmarshal([]byte(lines[1]), &row); err != nil {
		t.Fatal(err)
	}
	if row.Network != "8.8.8.0/24" {
		t.Fatalf("wrong network: %s", row.Network)
	}
	if row.Data["city"].(map[string]any)["geoname_id"] != float64(4294967295) {
		t.Fatal("uint32 lost precision")
	}
	if err := inspect(path, &failingWriter{}); err == nil {
		t.Fatal("metadata write failure was ignored")
	}
	if err := inspect(path, &failingWriter{writes: 1}); err == nil {
		t.Fatal("record write failure was ignored")
	}
	db, err := maxminddb.OpenBytes(first)
	if err != nil {
		t.Fatal(err)
	}
	// Break the data section while retaining readable metadata and tree pointers.
	first[int(db.Metadata.NodeCount)*int(db.Metadata.RecordSize)/4+16] = 0xff
	db.Close()
	if err := os.WriteFile(path, first, 0600); err != nil {
		t.Fatal(err)
	}
	if err := inspect(path, io.Discard); err == nil {
		t.Fatal("corrupt record accepted")
	}
}

func TestFailures(t *testing.T) {
	for _, input := range []string{
		"", "{}", strings.Replace(fixtureHeader, "NetInfo-City", "GeoIP2-City", 1),
		strings.Replace(fixtureHeader, "1790000000", "0", 1),
		fixtureHeader + "{", fixtureHeader + `{"network":"invalid"}`,
		fixtureHeader + `{"network":"8.8.8.0/24","data":{"bad":null}}`,
	} {
		if err := build(strings.NewReader(input), io.Discard); err == nil {
			t.Fatalf("accepted %s", input)
		}
	}
	if err := build(strings.NewReader(fixtureHeader+fixtureRecord), &failingWriter{}); err == nil {
		t.Fatal("output failure ignored")
	}
	if err := inspect("does-not-exist", io.Discard); err == nil {
		t.Fatal("missing database accepted")
	}
	if err := run(nil, nil, nil); err == nil {
		t.Fatal("missing mode accepted")
	}
	if err := run([]string{"inspect"}, nil, nil); err == nil {
		t.Fatal("missing filename accepted")
	}

	original := createTree
	defer func() { createTree = original }()
	createTree = func(opts mmdbwriter.Options) (*mmdbwriter.Tree, error) {
		opts.IPVersion = 3
		return original(opts)
	}
	if err := build(strings.NewReader(fixtureHeader), io.Discard); err == nil {
		t.Fatal("writer creation failure ignored")
	}
	createTree = func(opts mmdbwriter.Options) (*mmdbwriter.Tree, error) {
		opts.IncludeReservedNetworks = false
		return original(opts)
	}
	if err := build(strings.NewReader(fixtureHeader+strings.Replace(fixtureRecord, "8.8.8.0/24", "10.0.0.0/24", 1)), io.Discard); err == nil {
		t.Fatal("insertion failure ignored")
	}
}

func TestEncoding(t *testing.T) {
	for _, input := range []any{true, nil, json.Number("-1"), json.Number("4294967296"), map[string]any{"bad": nil}, []any{nil}} {
		if _, err := encode(input, ""); err == nil {
			t.Fatalf("accepted %v", input)
		}
	}
	if _, err := encode(json.Number("bad"), "latitude"); err == nil {
		t.Fatal("invalid double accepted")
	}
	if _, err := encode(map[string]any{}, ""); err != nil {
		t.Fatal(err)
	}
}

func TestInspectionIncludesUnexpectedAliases(t *testing.T) {
	original := createTree
	defer func() { createTree = original }()
	createTree = func(opts mmdbwriter.Options) (*mmdbwriter.Tree, error) {
		opts.DisableIPv4Aliasing = false
		return original(opts)
	}
	path := filepath.Join(t.TempDir(), "aliased.mmdb")
	if err := os.WriteFile(path, fixture(t), 0600); err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	if err := inspect(path, &out); err != nil {
		t.Fatal(err)
	}
	for _, alias := range []string{"::ffff:", "2001:", "2002:"} {
		if !strings.Contains(out.String(), alias) {
			t.Fatalf("inspection hid alias %s: %s", alias, out.String())
		}
	}
}

func TestMain(t *testing.T) {
	oldArgs, oldIn, oldOut, oldErr, oldExit := os.Args, os.Stdin, os.Stdout, os.Stderr, exit
	defer func() { os.Args, os.Stdin, os.Stdout, os.Stderr, exit = oldArgs, oldIn, oldOut, oldErr, oldExit }()
	path := filepath.Join(t.TempDir(), "input")
	if err := os.WriteFile(path, []byte(fixtureHeader+fixtureRecord), 0600); err != nil {
		t.Fatal(err)
	}
	input, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer input.Close()
	output, err := os.Create(filepath.Join(t.TempDir(), "output"))
	if err != nil {
		t.Fatal(err)
	}
	defer output.Close()
	os.Stdin, os.Stdout, os.Stderr = input, output, output
	exitCode := 0
	exit = func(code int) { exitCode = code }
	os.Args = []string{"exporter", "build"}
	main()
	if exitCode != 0 {
		t.Fatal("valid build failed")
	}
	os.Args = []string{"exporter"}
	main()
	if exitCode != 1 {
		t.Fatal("invalid command did not fail")
	}
}
