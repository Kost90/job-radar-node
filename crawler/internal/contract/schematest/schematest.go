// Package schematest loads the JSON Schemas from /contracts for tests. Only _test.go files import it,
// so the validator never ends up in the Lambda binary.
package schematest

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/santhosh-tekuri/jsonschema/v6"
)

// Dir is the absolute path of /contracts.
func Dir() string {
	_, file, _, _ := runtime.Caller(0)
	return filepath.Join(filepath.Dir(file), "..", "..", "..", "..", "contracts")
}

// Schema compiles contracts/<name>.schema.json, with "format" asserted (date-time must be RFC 3339).
func Schema(t testing.TB, name string) *jsonschema.Schema {
	t.Helper()
	path := filepath.Join(Dir(), name+".schema.json")
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	doc, err := jsonschema.UnmarshalJSON(f)
	if err != nil {
		t.Fatalf("%s: %v", path, err)
	}
	c := jsonschema.NewCompiler()
	c.AssertFormat()
	if err := c.AddResource(path, doc); err != nil {
		t.Fatal(err)
	}
	s, err := c.Compile(path)
	if err != nil {
		t.Fatalf("%s: %v", path, err)
	}
	return s
}

// Validate checks a JSON document, or any Go value after marshalling it, against the schema.
func Validate(s *jsonschema.Schema, v any) error {
	raw, ok := v.([]byte)
	if !ok {
		var err error
		if raw, err = json.Marshal(v); err != nil {
			return err
		}
	}
	inst, err := jsonschema.UnmarshalJSON(bytes.NewReader(raw))
	if err != nil {
		return err
	}
	return s.Validate(inst)
}

// Fixture is one file from contracts/fixtures.
type Fixture struct {
	Name  string
	Valid bool
	Raw   []byte
}

// Fixtures returns the fixtures of one contract, e.g. "job-matched.v1".
func Fixtures(t testing.TB, contract string) []Fixture {
	t.Helper()
	paths, err := filepath.Glob(filepath.Join(Dir(), "fixtures", contract+".*.json"))
	if err != nil || len(paths) == 0 {
		t.Fatalf("no fixtures for %s: %v", contract, err)
	}
	var out []Fixture
	for _, p := range paths {
		raw, err := os.ReadFile(p)
		if err != nil {
			t.Fatal(err)
		}
		name := filepath.Base(p)
		kind := strings.TrimPrefix(name, contract+".")
		if !strings.HasPrefix(kind, "valid-") && !strings.HasPrefix(kind, "invalid-") {
			t.Fatalf("%s: a fixture name says valid-* or invalid-*", name)
		}
		out = append(out, Fixture{Name: name, Valid: strings.HasPrefix(kind, "valid-"), Raw: raw})
	}
	return out
}
