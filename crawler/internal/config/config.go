// Package config holds companies.json and profile.json, embedded in the binary and validated at cold start.
package config

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"

	"github.com/Kost90/job-radar-node/crawler/internal/ats"
)

//go:embed companies.json
var companiesJSON []byte

//go:embed profile.json
var profileJSON []byte

// Company is one job board to crawl.
type Company struct {
	ATS  ats.Name `json:"ats"`
	Slug string   `json:"slug"`
}

// Profile is what the keyword filter looks for. Keywords are matched case-insensitively as whole words.
type Profile struct {
	TitleKeywords        []string `json:"titleKeywords"`
	ExcludeTitleKeywords []string `json:"excludeTitleKeywords"`
	SkillKeywords        []string `json:"skillKeywords"`
	Locations            []string `json:"locations"`
	MinScore             *float64 `json:"minScore"`
}

// slugs are put into URL paths: keep them to characters that need no escaping
var slugRe = regexp.MustCompile(`^[A-Za-z0-9._-]+$`)

// Load parses and validates the embedded files: a typo in the config fails the cold start with a clear error.
func Load() ([]Company, Profile, error) {
	companies, err := ParseCompanies(companiesJSON)
	if err != nil {
		return nil, Profile{}, fmt.Errorf("companies.json: %w", err)
	}
	profile, err := ParseProfile(profileJSON)
	if err != nil {
		return nil, Profile{}, fmt.Errorf("profile.json: %w", err)
	}
	return companies, profile, nil
}

func strict(raw []byte, v any) error {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields() // our own file: an unknown key is a typo
	return dec.Decode(v)
}

// ParseCompanies validates a companies.json document.
func ParseCompanies(raw []byte) ([]Company, error) {
	var companies []Company
	if err := strict(raw, &companies); err != nil {
		return nil, err
	}
	var errs []error
	for i, c := range companies {
		if !c.ATS.Valid() {
			errs = append(errs, fmt.Errorf("[%d].ats: %q is not one of %v", i, c.ATS, ats.Names))
		}
		if !slugRe.MatchString(c.Slug) {
			errs = append(errs, fmt.Errorf("[%d].slug: %q must match %s", i, c.Slug, slugRe))
		}
	}
	return companies, errors.Join(errs...)
}

// ParseProfile validates a profile.json document.
func ParseProfile(raw []byte) (Profile, error) {
	var p Profile
	if err := strict(raw, &p); err != nil {
		return Profile{}, err
	}
	var errs []error
	for name, list := range map[string][]string{
		"titleKeywords":        p.TitleKeywords,
		"excludeTitleKeywords": p.ExcludeTitleKeywords,
		"skillKeywords":        p.SkillKeywords,
		"locations":            p.Locations,
	} {
		if list == nil {
			errs = append(errs, fmt.Errorf("%s: required", name))
		}
		for i, w := range list {
			if w == "" {
				errs = append(errs, fmt.Errorf("%s[%d]: empty keyword", name, i))
			}
		}
	}
	if p.MinScore == nil {
		errs = append(errs, errors.New("minScore: required"))
	}
	return p, errors.Join(errs...)
}
