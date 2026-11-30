// Package contract holds the Go side of the contracts in /contracts. The JSON Schemas there are the
// source of truth; contract_test.go checks these types and Validate against them.
package contract

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	JobMatched        = "job-matched"
	JobMatchedVersion = 1
	// MaxDescription is in code points, as JSON Schema's maxLength (and the Zod refine) count them.
	MaxDescription = 8000
	MaxReasons     = 10
	MaxTop         = 5
)

var sources = []string{"greenhouse", "ashby", "workable"}

// JobMatchedV1 is the SQS message body: contracts/job-matched.v1.schema.json.
type JobMatchedV1 struct {
	Contract  string  `json:"contract"`
	Version   int     `json:"version"`
	RunID     string  `json:"runId"`
	CrawledAt string  `json:"crawledAt"`
	Job       JobV1   `json:"job"`
	Match     MatchV1 `json:"match"`
}

type JobV1 struct {
	Source      string `json:"source"`
	Company     string `json:"company"`
	ID          string `json:"id"`
	Title       string `json:"title"`
	Location    string `json:"location"`
	URL         string `json:"url"`
	Description string `json:"description"`
	UpdatedAt   string `json:"updatedAt"`
}

type MatchV1 struct {
	Score   int      `json:"score"`
	Reasons []string `json:"reasons"`
}

// Timestamp formats a time the way every contract carries it: RFC 3339 in UTC.
func Timestamp(t time.Time) string { return t.UTC().Format(time.RFC3339Nano) }

// Validate checks everything the schema checks, so the crawler never sends a message the processor rejects.
func (m JobMatchedV1) Validate() error {
	var errs []error
	add := func(format string, args ...any) { errs = append(errs, fmt.Errorf(format, args...)) }

	if m.Contract != JobMatched {
		add("contract: %q, want %q", m.Contract, JobMatched)
	}
	if m.Version != JobMatchedVersion {
		add("version: %d, want %d", m.Version, JobMatchedVersion)
	}
	if m.RunID == "" || len(m.RunID) > 128 {
		add("runId: must be 1-128 characters")
	}
	if !isTimestamp(m.CrawledAt) {
		add("crawledAt: %q is not RFC 3339", m.CrawledAt)
	}
	j := m.Job
	if !slices.Contains(sources, j.Source) {
		add("job.source: %q is not one of %v", j.Source, sources)
	}
	for name, v := range map[string]string{"job.company": j.Company, "job.id": j.ID, "job.title": j.Title} {
		if v == "" {
			add("%s: required", name)
		}
	}
	if !strings.HasPrefix(j.URL, "http://") && !strings.HasPrefix(j.URL, "https://") {
		add("job.url: %q is not an http(s) URL", j.URL)
	}
	if n := utf8.RuneCountInString(j.Description); n > MaxDescription {
		add("job.description: %d code points, max %d", n, MaxDescription)
	}
	if !isTimestamp(j.UpdatedAt) {
		add("job.updatedAt: %q is not RFC 3339", j.UpdatedAt)
	}
	if m.Match.Score < 0 || m.Match.Score > 100 {
		add("match.score: %d is outside 0-100", m.Match.Score)
	}
	if m.Match.Reasons == nil {
		add("match.reasons: required") // nil would marshal to null
	} else if len(m.Match.Reasons) > MaxReasons {
		add("match.reasons: %d items, max %d", len(m.Match.Reasons), MaxReasons)
	}
	return errors.Join(errs...)
}

// CrawlerRequest is the invoke payload: contracts/crawler-request.v1.schema.json.
type CrawlerRequest struct {
	DryRun bool `json:"dryRun"`
}

// ParseCrawlerRequest is strict: an unknown field or a wrong type fails the invocation instead of
// being ignored. Keys are compared exactly: encoding/json alone matches field names case-insensitively,
// so {"DRYRUN": true} would pass. An empty payload means {}.
func ParseCrawlerRequest(raw []byte) (CrawlerRequest, error) {
	var req CrawlerRequest
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return req, nil
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(trimmed, &fields); err != nil {
		return CrawlerRequest{}, fmt.Errorf("invalid crawler request: %w", err)
	}
	for key, value := range fields {
		if key != "dryRun" {
			return CrawlerRequest{}, fmt.Errorf("invalid crawler request: unknown field %q", key)
		}
		if err := json.Unmarshal(value, &req.DryRun); err != nil || bytes.Equal(bytes.TrimSpace(value), []byte("null")) {
			return CrawlerRequest{}, errors.New("invalid crawler request: dryRun must be a boolean")
		}
	}
	return req, nil
}

// CrawlerResponse is the invoke result: contracts/crawler-response.v1.schema.json.
type CrawlerResponse struct {
	RunID           string          `json:"runId"`
	DryRun          bool            `json:"dryRun"`
	Fetched         int             `json:"fetched"`
	Matched         int             `json:"matched"`
	Enqueued        int             `json:"enqueued"`
	FailedCompanies []FailedCompany `json:"failedCompanies"`
	Top             []TopJob        `json:"top"`
}

type FailedCompany struct {
	ATS   string `json:"ats"`
	Slug  string `json:"slug"`
	Error string `json:"error"`
}

type TopJob struct {
	Score   int    `json:"score"`
	Company string `json:"company"`
	Title   string `json:"title"`
	URL     string `json:"url"`
}

// TruncateRunes cuts s to at most max code points (runes), never inside one.
func TruncateRunes(s string, max int) string {
	n := 0
	for i := range s { // i walks rune starts
		if n == max {
			return s[:i]
		}
		n++
	}
	return s
}

func isTimestamp(s string) bool {
	_, err := time.Parse(time.RFC3339Nano, s)
	return err == nil
}
