package config

import (
	"strings"
	"testing"
)

func TestEmbeddedConfigIsValid(t *testing.T) {
	companies, profile, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if len(companies) == 0 || len(profile.TitleKeywords) == 0 || profile.MinScore == nil {
		t.Fatalf("companies = %d, profile = %+v", len(companies), profile)
	}
}

func TestParseCompaniesRejectsTypos(t *testing.T) {
	cases := map[string]string{
		`[{"ats":"lever","slug":"x"}]`:               "ats",
		`[{"ats":"ashby","slug":""}]`:                "slug",
		`[{"ats":"ashby","slug":"a/b"}]`:             "slug",
		`[{"ats":"ashby","slug":"x","sulg":"typo"}]`: "unknown field",
		`{"ats":"ashby"}`:                            "cannot unmarshal",
	}
	for in, want := range cases {
		if _, err := ParseCompanies([]byte(in)); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("ParseCompanies(%s) err = %v, want it to mention %q", in, err, want)
		}
	}
}

func TestParseProfileRejectsTypos(t *testing.T) {
	ok := `{"titleKeywords":["a"],"excludeTitleKeywords":[],"skillKeywords":["b"],"locations":["c"],"minScore":70}`
	if _, err := ParseProfile([]byte(ok)); err != nil {
		t.Fatal(err)
	}
	cases := map[string]string{
		`{"titleKeywords":["a"],"excludeTitleKeywords":[],"skillKeywords":["b"],"locations":["c"]}`:                    "minScore",
		`{"titleKeywords":["a"],"skillKeywords":["b"],"locations":["c"],"minScore":1}`:                                 "excludeTitleKeywords",
		`{"titleKeywords":[""],"excludeTitleKeywords":[],"skillKeywords":["b"],"locations":["c"],"minScore":1}`:        "empty keyword",
		`{"titleKeywords":["a"],"excludeTitleKeywords":[],"skillKeywords":["b"],"locations":["c"],"minScore":1,"x":1}`: "unknown field",
	}
	for in, want := range cases {
		if _, err := ParseProfile([]byte(in)); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("ParseProfile(%s) err = %v, want it to mention %q", in, err, want)
		}
	}
}
