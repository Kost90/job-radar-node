// Package ats fetches job postings from the public job-board APIs of Greenhouse, Ashby and Workable.
package ats

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"time"
)

// Name of an applicant tracking system.
type Name string

const (
	Greenhouse Name = "greenhouse"
	Ashby      Name = "ashby"
	Workable   Name = "workable"
)

// Names lists every supported ATS, in the order of the contract enum.
var Names = []Name{Greenhouse, Ashby, Workable}

// Valid reports whether n is a supported ATS.
func (n Name) Valid() bool { return slices.Contains(Names, n) }

// Job is one posting, the same shape for every ATS.
type Job struct {
	Source Name
	// Company is the board slug from companies.json.
	Company string
	// ID is stable for a posting inside its ATS: source#company#id is the dedup key.
	ID       string
	Title    string
	Location string
	URL      string
	// Description is plain text; empty where the ATS has none.
	Description string
	// UpdatedAt is the zero time when the ATS sent a date that does not parse.
	UpdatedAt time.Time
}

// Source fetches every posting of one board.
type Source interface {
	Name() Name
	FetchJobs(ctx context.Context, board string) ([]Job, error)
}

// parseTime accepts what the three APIs send: RFC 3339 with or without fractions, or a plain date
// (Workable's published_on). Anything else gives the zero time, which the filter rejects as an invalid date.
func parseTime(s string) time.Time {
	for _, layout := range []string{time.RFC3339Nano, "2006-01-02"} {
		if t, err := time.Parse(layout, s); err == nil {
			return t
		}
	}
	return time.Time{}
}

// fields collects "jobs[i].name: required" problems, so a broken response names what is missing.
type fields struct{ missing []string }

func (f *fields) str(i int, name string, p *string) string {
	if p == nil {
		f.missing = append(f.missing, fmt.Sprintf("jobs[%d].%s", i, name))
		return ""
	}
	return *p
}

func (f *fields) err(board string) error {
	if len(f.missing) == 0 {
		return nil
	}
	shown := f.missing
	if len(shown) > 5 {
		shown = append(shown[:5:5], fmt.Sprintf("… %d more", len(f.missing)-5))
	}
	return fmt.Errorf("unexpected response for %s: missing %s", board, strings.Join(shown, ", "))
}

// opt returns the string or "" for a missing or null field.
func opt(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}
