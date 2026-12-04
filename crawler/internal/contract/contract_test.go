package contract_test

import (
	"bytes"
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/Kost90/job-radar-node/crawler/internal/contract"
	"github.com/Kost90/job-radar-node/crawler/internal/contract/schematest"
)

// dashboard.v1 has no Go side; it is listed so its fixtures are checked against the schema by a second validator.
var contracts = []string{"job-matched.v1", "crawler-request.v1", "crawler-response.v1", "processor-response.v1", "dashboard.v1"}

// The fixtures are what both implementations are tested against, so first make sure they say what
// their names claim, according to the schemas themselves.
func TestFixturesAgreeWithTheirSchema(t *testing.T) {
	for _, c := range contracts {
		schema := schematest.Schema(t, c)
		for _, f := range schematest.Fixtures(t, c) {
			err := schematest.Validate(schema, f.Raw)
			if f.Valid && err != nil {
				t.Errorf("%s: the schema rejects a valid fixture: %v", f.Name, err)
			}
			if !f.Valid && err == nil {
				t.Errorf("%s: the schema accepts an invalid fixture", f.Name)
			}
		}
	}
}

func TestEveryFixtureBelongsToAContract(t *testing.T) {
	paths, _ := filepath.Glob(filepath.Join(schematest.Dir(), "fixtures", "*.json"))
	for _, p := range paths {
		name := filepath.Base(p)
		known := false
		for _, c := range contracts {
			known = known || strings.HasPrefix(name, c+".")
		}
		if !known {
			t.Errorf("%s: no contract with that prefix", name)
		}
	}
}

// decodeJobMatched is how a strict Go consumer would read a message: unknown fields fail, then Validate.
func decodeJobMatched(raw []byte) (contract.JobMatchedV1, error) {
	var m contract.JobMatchedV1
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&m); err != nil {
		return m, err
	}
	return m, m.Validate()
}

func TestJobMatchedValidateAgreesWithTheSchema(t *testing.T) {
	schema := schematest.Schema(t, "job-matched.v1")
	for _, f := range schematest.Fixtures(t, "job-matched.v1") {
		m, err := decodeJobMatched(f.Raw)
		if f.Valid != (err == nil) {
			t.Errorf("%s: valid=%v but Go says err=%v", f.Name, f.Valid, err)
		}
		if f.Valid {
			// what Go writes back must still be valid: no field lost or renamed
			if err := schematest.Validate(schema, m); err != nil {
				t.Errorf("%s: re-encoded message breaks the schema: %v", f.Name, err)
			}
		}
	}
}

func TestParseCrawlerRequest(t *testing.T) {
	for _, f := range schematest.Fixtures(t, "crawler-request.v1") {
		_, err := contract.ParseCrawlerRequest(f.Raw)
		if f.Valid != (err == nil) {
			t.Errorf("%s: valid=%v but ParseCrawlerRequest says err=%v", f.Name, f.Valid, err)
		}
	}
	for _, raw := range []string{"", "  ", "null"} {
		req, err := contract.ParseCrawlerRequest([]byte(raw))
		if err != nil || req.DryRun {
			t.Errorf("%q: an empty payload is {} (req=%+v err=%v)", raw, req, err)
		}
	}
	if req, _ := contract.ParseCrawlerRequest([]byte(`{"dryRun":true}`)); !req.DryRun {
		t.Error("dryRun not read")
	}
	if _, err := contract.ParseCrawlerRequest([]byte(`{"dryrun":true}`)); err == nil {
		t.Error("a misspelled dryRun must fail, not send real messages")
	}
}

func TestCrawlerResponseFixturesDecode(t *testing.T) {
	for _, f := range schematest.Fixtures(t, "crawler-response.v1") {
		if !f.Valid {
			continue
		}
		var r contract.CrawlerResponse
		dec := json.NewDecoder(bytes.NewReader(f.Raw))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&r); err != nil {
			t.Errorf("%s: %v", f.Name, err)
		}
	}
}

func TestTruncateRunes(t *testing.T) {
	cases := []struct {
		in   string
		max  int
		want string
	}{
		{"hello", 10, "hello"},
		{"hello", 5, "hello"},
		{"hello", 3, "hel"},
		{"héllo", 2, "hé"},
		{"a😀b", 2, "a😀"}, // one code point, however many bytes or UTF-16 units
		{"a😀b", 1, "a"},
		{"abc", 0, ""},
		{"", 0, ""},
	}
	for _, tc := range cases {
		got := contract.TruncateRunes(tc.in, tc.max)
		if got != tc.want || utf8.RuneCountInString(got) > tc.max {
			t.Errorf("TruncateRunes(%q, %d) = %q, want %q", tc.in, tc.max, got, tc.want)
		}
	}
}
