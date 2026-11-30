// Package run is one crawler invocation: crawl → filter → dedup → sort → publish.
// It is the Go half of what runPipeline() did in the single Node function.
package run

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/Kost90/job-radar-node/crawler/internal/ats"
	"github.com/Kost90/job-radar-node/crawler/internal/config"
	"github.com/Kost90/job-radar-node/crawler/internal/contract"
	"github.com/Kost90/job-radar-node/crawler/internal/crawl"
	"github.com/Kost90/job-radar-node/crawler/internal/filter"
	"github.com/Kost90/job-radar-node/crawler/internal/queue"
)

// Deps are everything a run touches; tests stub the sources and the publisher.
type Deps struct {
	Companies   []config.Company
	Sources     map[ats.Name]ats.Source
	Profile     config.Profile
	Publisher   queue.Publisher // may be nil when every run is a dry run (local use)
	Now         func() time.Time
	Concurrency int
}

// Result is the response plus what the callers log or print.
type Result struct {
	Response contract.CrawlerResponse
	Messages []contract.JobMatchedV1
	Errors   []crawl.Error
	// Invalid are matched jobs whose message would break the contract (e.g. a relative URL).
	// They are left out and logged; one odd posting must not stop the rest from being sent.
	Invalid []InvalidMessage
}

// InvalidMessage names a dropped job without its content.
type InvalidMessage struct {
	ATS     ats.Name
	Company string
	ID      string
	Error   string
}

// ErrAllCompaniesFailed marks the invocation as failed, so the error alarm fires.
var ErrAllCompaniesFailed = errors.New("every company failed, see the warnings")

// Run crawls and filters; unless it is a dry run, it publishes one message per matched job.
// A failing board is a warning; every board failing, or SQS not taking the messages, is an error.
func Run(ctx context.Context, d Deps, runID string, req contract.CrawlerRequest) (Result, error) {
	now := time.Now
	if d.Now != nil {
		now = d.Now
	}

	crawled := crawl.Crawl(ctx, d.Companies, d.Sources, d.Concurrency)
	started := now()
	matches := filter.Matches(crawled.Jobs, d.Profile, started)

	msgs := make([]contract.JobMatchedV1, 0, len(matches))
	var invalid []InvalidMessage
	for _, m := range matches {
		msg := message(runID, started, m)
		if err := msg.Validate(); err != nil {
			invalid = append(invalid, InvalidMessage{ATS: m.Job.Source, Company: m.Job.Company, ID: m.Job.ID, Error: err.Error()})
			continue
		}
		msgs = append(msgs, msg)
	}

	res := Result{
		Messages: msgs,
		Errors:   crawled.Errors,
		Invalid:  invalid,
		Response: contract.CrawlerResponse{
			RunID:           runID,
			DryRun:          req.DryRun,
			Fetched:         len(crawled.Jobs),
			Matched:         len(msgs),
			FailedCompanies: failed(crawled.Errors),
			Top:             top(msgs),
		},
	}

	if len(d.Companies) > 0 && len(crawled.Errors) == len(d.Companies) {
		return res, ErrAllCompaniesFailed
	}
	if req.DryRun || len(msgs) == 0 {
		return res, nil
	}
	if d.Publisher == nil {
		return res, errors.New("no publisher configured: only dry runs are possible")
	}
	sent, err := d.Publisher.Publish(ctx, msgs)
	res.Response.Enqueued = sent
	if err != nil {
		return res, fmt.Errorf("publish: %d of %d messages enqueued: %w", sent, len(msgs), err)
	}
	return res, nil
}

func message(runID string, crawledAt time.Time, m filter.Scored) contract.JobMatchedV1 {
	reasons := m.Reasons
	if len(reasons) > contract.MaxReasons {
		reasons = reasons[:contract.MaxReasons]
	}
	return contract.JobMatchedV1{
		Contract:  contract.JobMatched,
		Version:   contract.JobMatchedVersion,
		RunID:     runID,
		CrawledAt: contract.Timestamp(crawledAt),
		Job: contract.JobV1{
			Source:      string(m.Job.Source),
			Company:     m.Job.Company,
			ID:          m.Job.ID,
			Title:       m.Job.Title,
			Location:    m.Job.Location,
			URL:         m.Job.URL,
			Description: contract.TruncateRunes(m.Job.Description, contract.MaxDescription),
			UpdatedAt:   contract.Timestamp(m.Job.UpdatedAt),
		},
		Match: contract.MatchV1{Score: m.Score, Reasons: append([]string{}, reasons...)},
	}
}

func failed(errs []crawl.Error) []contract.FailedCompany {
	out := make([]contract.FailedCompany, 0, len(errs))
	for _, e := range errs {
		out = append(out, contract.FailedCompany{ATS: string(e.Company.ATS), Slug: e.Company.Slug, Error: e.Message})
	}
	return out
}

// top: msgs are sorted by score, best first
func top(msgs []contract.JobMatchedV1) []contract.TopJob {
	out := make([]contract.TopJob, 0, contract.MaxTop)
	for _, m := range msgs[:min(len(msgs), contract.MaxTop)] {
		out = append(out, contract.TopJob{Score: m.Match.Score, Company: m.Job.Company, Title: m.Job.Title, URL: m.Job.URL})
	}
	return out
}

// Log writes one warning per failed board or dropped message and one summary line. It never logs descriptions.
func Log(l *slog.Logger, r Result, err error) {
	for _, e := range r.Errors {
		l.Warn("company failed", "ats", string(e.Company.ATS), "slug", e.Company.Slug, "error", e.Message)
	}
	for _, m := range r.Invalid {
		l.Warn("message breaks contract, not sent", "ats", string(m.ATS), "company", m.Company, "id", m.ID, "error", m.Error)
	}
	resp := r.Response
	attrs := []any{
		"runId", resp.RunID,
		"dryRun", resp.DryRun,
		"fetched", resp.Fetched,
		"matched", resp.Matched,
		"enqueued", resp.Enqueued,
		"failed", len(r.Errors),
		"invalid", len(r.Invalid),
	}
	if err != nil {
		l.Error("run failed", append(attrs, "error", err.Error())...)
		return
	}
	l.Info("run finished", attrs...)
}
