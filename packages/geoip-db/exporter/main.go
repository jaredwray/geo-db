// The pinned MMDB worker consumes the adapter's JSON stream, never source URLs.
package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"runtime/debug"
	"strconv"

	"github.com/maxmind/mmdbwriter"
	"github.com/maxmind/mmdbwriter/mmdbtype"
	maxminddb "github.com/oschwald/maxminddb-golang/v2"
)

type header struct {
	SchemaVersion string `json:"schemaVersion"`
	DatabaseType  string `json:"databaseType"`
	ReleaseID     string `json:"releaseId"`
	BuildEpoch    int64  `json:"buildEpoch"`
}

type record struct {
	Network string         `json:"network"`
	Data    map[string]any `json:"data"`
}

var createTree = mmdbwriter.New
var readBuildInfo = debug.ReadBuildInfo

// Report the compiled dependencies rather than assuming go.mod matches this executable.
func version(output io.Writer) error {
	info, ok := readBuildInfo()
	if !ok {
		return errors.New("worker build information unavailable")
	}
	modules := map[string]string{}
	for _, dependency := range info.Deps {
		if dependency.Replace != nil {
			return fmt.Errorf("replaced worker dependency: %s", dependency.Path)
		}
		modules[dependency.Path] = dependency.Version
	}
	return json.NewEncoder(output).Encode(struct {
		ExporterVersion string            `json:"exporterVersion"`
		Go              string            `json:"go"`
		Modules         map[string]string `json:"modules"`
	}{"1", info.GoVersion, modules})
}

// JSON numbers retain their exact decimal representation until the MMDB type is chosen.
func encode(value any, field string) (mmdbtype.DataType, error) {
	switch v := value.(type) {
	case string:
		return mmdbtype.String(v), nil
	case json.Number:
		if field == "latitude" || field == "longitude" {
			n, err := v.Float64()
			return mmdbtype.Float64(n), err
		}
		n, err := strconv.ParseUint(string(v), 10, 32)
		return mmdbtype.Uint32(n), err
	case map[string]any:
		result := mmdbtype.Map{}
		for key, item := range v {
			converted, err := encode(item, key)
			if err != nil {
				return nil, err
			}
			result[mmdbtype.String(key)] = converted
		}
		return result, nil
	case []any:
		result := mmdbtype.Slice{}
		for _, item := range v {
			converted, err := encode(item, field)
			if err != nil {
				return nil, err
			}
			result = append(result, converted)
		}
		return result, nil
	default:
		return nil, fmt.Errorf("unsupported record value %T", value)
	}
}

const sharedValueLimit = 16384

// The writer deduplicates whole records. Share common immutable subrecords too,
// so each distinct city/coordinate combination does not retain another country
// and subdivision map. Bound the cache for unexpected high-cardinality input.
func encodeRecord(data map[string]any, shared map[string]mmdbtype.DataType) (mmdbtype.Map, error) {
	result := mmdbtype.Map{}
	for field, item := range data {
		key := ""
		if field == "country" || field == "subdivisions" {
			serialized, err := json.Marshal(item)
			if err != nil {
				return nil, err
			}
			key = field + ":" + string(serialized)
			if value, ok := shared[key]; ok {
				result[mmdbtype.String(field)] = value
				continue
			}
		}
		value, err := encode(item, field)
		if err != nil {
			return nil, err
		}
		result[mmdbtype.String(field)] = value
		if key != "" && len(shared) < sharedValueLimit {
			shared[key] = value
		}
	}
	return result, nil
}

func build(input io.Reader, output io.Writer) error {
	decoder := json.NewDecoder(input)
	decoder.UseNumber()
	var h header
	if err := decoder.Decode(&h); err != nil {
		return err
	}
	if h.SchemaVersion != "1" || h.ReleaseID == "" || h.BuildEpoch <= 0 ||
		(h.DatabaseType != "NetInfo-City" && h.DatabaseType != "NetInfo-ASN") {
		return errors.New("invalid exporter header")
	}
	tree, err := createTree(mmdbwriter.Options{
		IPVersion: 6, RecordSize: 32, BuildEpoch: h.BuildEpoch,
		DatabaseType: h.DatabaseType, Languages: []string{"en"},
		Description: map[string]string{"en": h.DatabaseType + "; release=" + h.ReleaseID + "; schema=1; exporter=1; mmdbwriter=1.2.0"},
		// Canonical SQLite already applies our scope policy; never filter it a second time.
		IncludeReservedNetworks: true, DisableIPv4Aliasing: true,
	})
	if err != nil {
		return err
	}
	shared := map[string]mmdbtype.DataType{}
	for {
		var row record
		err := decoder.Decode(&row)
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return err
		}
		_, prefix, err := net.ParseCIDR(row.Network)
		if err != nil {
			return err
		}
		value, err := encodeRecord(row.Data, shared)
		if err != nil {
			return err
		}
		if err := tree.Insert(prefix, value); err != nil {
			return err
		}
	}
	_, err = tree.WriteTo(output)
	return err
}

// An independent implementation enumerates the complete exported network coverage.
func inspect(path string, output io.Writer) error {
	db, err := maxminddb.Open(path)
	if err != nil {
		return err
	}
	defer db.Close()
	encoder := json.NewEncoder(output)
	if err := encoder.Encode(db.Metadata); err != nil {
		return err
	}
	// Include aliases so an accidental writer alias cannot hide from parity validation.
	for result := range db.Networks(maxminddb.IncludeAliasedNetworks()) {
		var data map[string]any
		if err := result.Decode(&data); err != nil {
			return err
		}
		if err := encoder.Encode(record{Network: result.Prefix().String(), Data: data}); err != nil {
			return err
		}
	}
	return nil
}

func run(args []string, input io.Reader, output io.Writer) error {
	if len(args) == 1 && args[0] == "version" {
		return version(output)
	}
	if len(args) == 1 && args[0] == "build" {
		return build(input, output)
	}
	if len(args) == 2 && args[0] == "inspect" {
		return inspect(args[1], output)
	}
	return errors.New("usage: geoip-exporter version | build | inspect FILE")
}

var exit = os.Exit

func main() {
	if err := run(os.Args[1:], os.Stdin, os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, err)
		exit(1)
	}
}
