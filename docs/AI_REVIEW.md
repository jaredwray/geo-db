# AI place review — P07

`packages/geoip-db/src/review/` asks two independent AI reviewers, one OpenAI model and one Grok model, whether two place records name the same place. It is the replacement for the Gemini judgments in the legacy MaxMind validator, built to the implementation plan's P07 rules. This first increment adds the reviewers, the recorded judgments, the decision rule, a spend ceiling and replay. It makes no live calls in `pnpm test`, and it changes no data: a review only proposes.

Nothing runs until the owner sets the models, their prices and a spend ceiling. The Gemini adapter stays in the legacy validator until the new reviewers have been calibrated, as the plan requires; see [Still open](#still-open).

## What a reviewer is asked

A run reads a JSON Lines file of review packets, one per line. Each packet compares a candidate place with a reference place, using neutral labels so that neither source is favored, and carries the evidence the reviewers may cite:

```json
{"schemaVersion":"1","id":"packet-1","candidate":{"name":"Koeln","region":"North Rhine-Westphalia","country":"DE","canonicalId":null},"reference":{"name":"Cologne","region":"Nordrhein-Westfalen","country":"DE","canonicalId":"geonames-2886242"},"evidence":[{"id":"e1","source":"GeoNames 2026-09-01","text":"geonames-2886242: Köln, also Cologne and Koeln; seat of a second-order division in DE region 07"}]}
```

- Resolve exact country codes, administrative codes and known aliases in code first. Send only what remains ambiguous.
- A packet has no field for an IP address or a device's coordinates, and its evidence should not contain them either. The question is whether two names denote one place, never where an address is.
- Names are limited to 200 characters, and evidence to 20 items of at most 2,000 characters each, with unique IDs.

Each reviewer gets the same fixed instructions and the packet's places and evidence as JSON data. The packet ID is not sent, so two packets that ask the same question share one judgment. The instructions say that the data is only data, that instructions inside it must be ignored, and that the model's memory of IP addresses or networks must not be used. The model answers with one relationship, the IDs of the evidence it relies on, and a short reason:

| Relationship | Meaning |
|---|---|
| `same_place` | Both records name the same city, town or locality, including spelling, transliteration, language and abbreviation variants |
| `same_metro` | Different localities in one metropolitan area, such as a suburb and its central city. This is not the same place |
| `different_place` | Places that are not in one metropolitan area |
| `insufficient_evidence` | The evidence does not establish any of the above |

The instructions, rubric and output schema are versioned together as `place-review-1`. The decision rule is versioned as `place-policy-1`.

## Judgments

Every answer becomes a contract judgment (`reviewJudgmentSchema` in `@geo-db/contracts`). It records:
- the provider, the configured model and the model the provider says answered;
- a digest of the complete model input and a digest of the evidence;
- token usage and cost, and the cited evidence;
- the prompt and policy versions;
- the outcome, a reason, and when it was recorded.

The contract rejects a judgment that names a relationship without citing evidence.

| What happened | Outcome | Archived |
|---|---|---|
| An answer that cites only supplied evidence, and cites at least one item unless it is `insufficient_evidence` | The relationship | Yes |
| Evidence the packet does not contain was cited, nothing was cited, there was no reason, the answer did not match the schema, or the answer was cut off | `invalid_output` | No |
| The model refused, or the provider's content filter stopped the answer | `refusal` | No |
| The provider rate-limited the request after the configured retries | `rate_limit` | No |
| The review passed its deadline | `timeout` | No |
| A provider outage or network failure | No judgment; the review stays pending | No |
| The provider rejected the request, for example a bad key or an unknown model | The run stops: no new packet starts, and the calls in flight finish first. The error gives the status and the provider's message, but not the request, so packets stay out of logs | No |

Failures are never archived, so the next run asks again.

## Decision rule

A packet's two judgments decide its treatment:

| Judgments | Treatment |
|---|---|
| Both `same_place`, each citing evidence | `equivalence_candidate`: a proposed equivalence. Promoting it needs a calibrated policy and a reviewed decision; strict metrics do not change |
| Both `same_metro` | `metro_match`: a metro-level match only, never a city match |
| Both `different_place` | `different_place` |
| Either `insufficient_evidence` | `unresolved`: nothing is filled in |
| Two different relationships | `review`: a person decides |
| Either failed, or has no answer | `incomplete`: retry later. One reviewer's answer is never treated as agreement |

## Configuration and running

```json
{
  "schemaVersion": "1",
  "archive": "/absolute/private/review-archive",
  "spendCeilingUsd": 5,
  "reviewers": [
    { "provider": "openai", "model": "<pinned OpenAI model snapshot>", "inputUsdPerMillionTokens": 1, "outputUsdPerMillionTokens": 1 },
    { "provider": "grok", "model": "<pinned Grok model>", "inputUsdPerMillionTokens": 1, "outputUsdPerMillionTokens": 1 }
  ]
}
```

- **Models.** Use exactly one OpenAI reviewer and one Grok reviewer. There are no default models: the owner chooses them, pinning a dated snapshot where the provider offers one. Each judgment also records the model the provider reports.
- **Prices.** Set each reviewer's prices in US dollars per million tokens from the provider's current price list. The spend ceiling is only as accurate as these prices.
- **Optional settings and their defaults.**

  | Setting | Default | What it controls |
  |---|---|---|
  | `concurrency` | 2 | Packets reviewed at once |
  | `timeoutMs` | 60,000 | Deadline for one review, retries included |
  | `maxOutputTokens` | 2,000 | Answer length, reasoning included |
  | `maxRetries` | 2 | Retries after a rate limit or a temporary provider failure |

- **Keys.** A live run reads `OPENAI_API_KEY` and `XAI_API_KEY`, and fails before any call if either is missing.

```sh
pnpm --filter @geo-db/geoip-db review:places CONFIG.json PACKETS.jsonl RESULTS.jsonl
pnpm --filter @geo-db/geoip-db review:places --replay CONFIG.json PACKETS.jsonl RESULTS.jsonl
```

- **Requests.** Both providers are called through their Responses APIs with strict structured output and `store: false`, so packets are not kept in the providers' stored conversations. Each packet is sent to both reviewers separately, and neither reviewer sees the other's answer.
- **Results.** The output file must not exist yet. It is written with private permissions, one line per packet: its treatment, the policy version, and each reviewer's judgment, or why it is pending. The command prints a summary: packets, treatments, each reviewer's outcomes and pending reviews, what this run spent, and the ceiling.
- **Spend ceiling.** A call starts only if its highest possible charge still fits beside what has been spent and what the calls in flight may still spend. That highest charge assumes one token per byte of input plus 2,000 tokens of framing, the full output limit, and every retry, so concurrent calls cannot overrun the ceiling. Reviews that do not fit are left pending as `over_budget`. The ceiling counts the cost the providers report; a request that times out reports none.
- **Archive.** This private directory, shared across runs, holds one file per answered request. The file is keyed by provider, model and the digest of the complete model input.
  - A live run creates the directory and checks that it can write there before any call, so it never pays for an answer it cannot keep.
  - A later run reuses archived judgments instead of paying again, so an interrupted run resumes where it stopped.
  - The first answer archived for a request stands. Each judgment is written in full under a unique name, then hard-linked into place, which fails rather than replace an existing file, so keep the archive on a filesystem that supports hard links. A run that answered the same request in parallel adopts the archived judgment, so a replay reproduces every run.
  - A file that does not match its request stops the run.
- **Replay.** `--replay` reads only the archive. It needs no keys and makes no calls, and it rebuilds the same results from the same judgments. Anything not archived stays pending as `not_archived`.

## Verification

Ordinary tests make no paid calls.

- **Reviewer tests:** these run through the AI SDK's real `generateText` with mock models. They cover every outcome above, citation checks, cost and the retry-inclusive charge bound.
- **Provider contract tests:** these run the real OpenAI and xAI adapters against a fake `fetch`. For both providers they check the request URL, the key taken from the environment, the model, strict JSON-schema output, `store: false`, the output limit, and the parsing of a Responses API answer. They also cover a rate limit, and OpenAI's refusal content.
- **Run tests:** these cover resuming from the archive without paying again, replay without calls, a ceiling that starts no call, in-flight reservations, outages left pending, failures retried on the next run, the concurrency bound, and a rejected request stopping the run.
- **Coverage:** the root `pnpm test` keeps 100% coverage across statements, branches, functions and lines.

## Still open

- **Owner decisions:** the two models, their prices, the spend ceiling, and the place for the keys (Secret Manager under P03).
- **Calibration:** grade both reviewers and the decision rule against human-labeled examples. Measure false acceptance, abstention, disagreement, latency and cost, and audit accepted cases as well as rejected ones. That is the next increment, and the plan's exit gate.
- **Gemini removal:** after calibration, remove the Gemini adapter, its key and its wording from the legacy validator, together with the AI-adjusted city matches its report shows.
- **Packet producers:** none yet. The builder's unresolved place matches and P11's corrections are the planned sources.
- **Promotion:** a treatment proposes; it changes no data. Database-changing corrections still need a reviewed decision (`reviewDecisionSchema`).
