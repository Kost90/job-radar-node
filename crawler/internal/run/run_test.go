package run

import (
	"context"
	"errors"
	"strconv"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/Kost90/job-radar-node/crawler/internal/ats"
	"github.com/Kost90/job-radar-node/crawler/internal/config"
	"github.com/Kost90/job-radar-node/crawler/internal/contract"
	"github.com/Kost90/job-radar-node/crawler/internal/contract/schematest"
)

var now = time.Date(2026, 11, 27, 7, 0, 0, 0, time.UTC)

func minScore(v float64) *float64 { return &v }

var profile = config.Profile{
	TitleKeywords:        []string{"backend"},
	ExcludeTitleKeywords: []string{"intern"},
	SkillKeywords:        []string{"typescript", "aws", "sql"},
	Locations:            []string{"london"},
	MinScore:             minScore(50),
}

// keyword score = 40 + 10 per skill: "typescript" -> 50, "typescript aws sql" -> 70
func job(id string, mods ...func(*ats.Job)) ats.Job {
	j := ats.Job{
		Source: ats.Greenhouse, Company: "acme", ID: id, Title: "Backend Engineer", Location: "London",
		URL: "https://jobs.example/" + id, Description: "typescript", UpdatedAt: now.Add(-time.Hour),
	}
	for _, m := range mods {
		m(&j)
	}
	return j
}

type source map[string]any // board -> []ats.Job or error

func (s source) Name() ats.Name { return ats.Greenhouse }
func (s source) FetchJobs(_ context.Context, board string) ([]ats.Job, error) {
	switch v := s[board].(type) {
	case error:
		return nil, v
	case []ats.Job:
		return v, nil
	}
	return nil, nil
}

type publisher struct {
	got []contract.JobMatchedV1
	err error
}

func (p *publisher) Publish(_ context.Context, msgs []contract.JobMatchedV1) (int, error) {
	p.got = append(p.got, msgs...)
	if p.err != nil {
		return len(msgs) - 1, p.err
	}
	return len(msgs), nil
}

func deps(boards source, pub *publisher) Deps {
	var companies []config.Company
	for slug := range boards {
		companies = append(companies, config.Company{ATS: ats.Greenhouse, Slug: slug})
	}
	return Deps{
		Companies: companies,
		Sources:   map[ats.Name]ats.Source{ats.Greenhouse: boards, ats.Ashby: boards, ats.Workable: boards},
		Profile:   profile,
		Publisher: pub,
		Now:       func() time.Time { return now },
	}
}

func TestPublishesOneMessagePerMatchedJob(t *testing.T) {
	pub := &publisher{}
	res, err := Run(context.Background(), deps(source{"acme": []ats.Job{
		job("1"),
		job("2", func(j *ats.Job) { j.Title = "Frontend" }),
		job("3", func(j *ats.Job) { j.Description = "typescript aws sql" }),
	}}, pub), "r1", contract.CrawlerRequest{})
	if err != nil {
		t.Fatal(err)
	}
	r := res.Response
	if r.Fetched != 3 || r.Matched != 2 || r.Enqueued != 2 || r.DryRun || r.RunID != "r1" {
		t.Errorf("response = %+v", r)
	}
	if len(pub.got) != 2 || pub.got[0].Job.ID != "3" || pub.got[1].Job.ID != "1" {
		t.Fatalf("published %+v, want the best score first", pub.got)
	}
	m := pub.got[0]
	if m.Match.Score != 70 || m.RunID != "r1" || m.CrawledAt != "2026-11-27T07:00:00Z" || m.Job.UpdatedAt != "2026-11-27T06:00:00Z" {
		t.Errorf("message = %+v", m)
	}
}

// The contract test that matters most: what Run produces is what the processor accepts.
func TestMessagesAndResponseMatchTheContracts(t *testing.T) {
	msgSchema := schematest.Schema(t, "job-matched.v1")
	respSchema := schematest.Schema(t, "crawler-response.v1")

	pub := &publisher{}
	long := strings.Repeat("😀", contract.MaxDescription) // one code point each: must be cut to 8000
	jobs := []ats.Job{
		job("1", func(j *ats.Job) { j.Description = "typescript " + long }),
		job("2", func(j *ats.Job) { j.Source = ats.Ashby; j.Location = "London, UK" }),
		job("3", func(j *ats.Job) {
			j.Source = ats.Workable
			j.UpdatedAt = time.Date(2026, 11, 25, 0, 0, 0, 0, time.FixedZone("EST", -5*3600))
		}),
	}
	res, err := Run(context.Background(), deps(source{"acme": jobs, "broken": errors.New("HTTP 500 for x")}, pub), "r1", contract.CrawlerRequest{})
	if err != nil {
		t.Fatal(err)
	}
	if len(pub.got) != 3 {
		t.Fatalf("published %d", len(pub.got))
	}
	for _, m := range pub.got {
		if err := schematest.Validate(msgSchema, m); err != nil {
			t.Errorf("message %s breaks job-matched.v1: %v", m.Job.ID, err)
		}
	}
	if n := utf8.RuneCountInString(pub.got[0].Job.Description); n != contract.MaxDescription {
		t.Errorf("description is %d code points, want exactly %d", n, contract.MaxDescription)
	}
	if err := schematest.Validate(respSchema, res.Response); err != nil {
		t.Errorf("response breaks crawler-response.v1: %v", err)
	}
	if len(res.Response.FailedCompanies) != 1 || res.Response.FailedCompanies[0].Slug != "broken" {
		t.Errorf("failedCompanies = %+v", res.Response.FailedCompanies)
	}
}

func TestABadMessageIsDroppedAndTheRestAreSent(t *testing.T) {
	pub := &publisher{}
	res, err := Run(context.Background(), deps(source{"acme": []ats.Job{
		job("1"),
		job("relative", func(j *ats.Job) { j.URL = "/jobs/relative"; j.Description = "typescript aws sql" }),
		job("3"),
	}}, pub), "r1", contract.CrawlerRequest{})
	if err != nil {
		t.Fatalf("one bad job must not fail the run: %v", err)
	}
	if len(pub.got) != 2 || res.Response.Matched != 2 || res.Response.Enqueued != 2 {
		t.Errorf("published %d, response %+v", len(pub.got), res.Response)
	}
	if len(res.Invalid) != 1 || res.Invalid[0].ID != "relative" || !strings.Contains(res.Invalid[0].Error, "job.url") {
		t.Errorf("invalid = %+v", res.Invalid)
	}
	for _, top := range res.Response.Top {
		if top.URL == "/jobs/relative" {
			t.Error("a dropped job must not appear in top")
		}
	}
}

func TestEmptyRunStillMatchesTheResponseContract(t *testing.T) {
	res, err := Run(context.Background(), deps(source{"acme": []ats.Job{}}, &publisher{}), "r1", contract.CrawlerRequest{DryRun: true})
	if err != nil {
		t.Fatal(err)
	}
	if err := schematest.Validate(schematest.Schema(t, "crawler-response.v1"), res.Response); err != nil {
		t.Errorf("empty slices must be [], not null: %v", err)
	}
}

func TestDryRunNeverPublishes(t *testing.T) {
	pub := &publisher{}
	res, err := Run(context.Background(), deps(source{"acme": []ats.Job{job("1"), job("2")}}, pub), "r1", contract.CrawlerRequest{DryRun: true})
	if err != nil {
		t.Fatal(err)
	}
	if len(pub.got) != 0 || res.Response.Enqueued != 0 || !res.Response.DryRun || res.Response.Matched != 2 || len(res.Messages) != 2 {
		t.Errorf("response = %+v, published = %d", res.Response, len(pub.got))
	}
}

func TestDryRunWorksWithoutAPublisher(t *testing.T) {
	d := deps(source{"acme": []ats.Job{job("1")}}, nil)
	d.Publisher = nil
	if _, err := Run(context.Background(), d, "r1", contract.CrawlerRequest{DryRun: true}); err != nil {
		t.Fatal(err)
	}
	if _, err := Run(context.Background(), d, "r1", contract.CrawlerRequest{}); err == nil {
		t.Error("a real run without a publisher must fail, not drop the jobs")
	}
}

func TestDedupsTheSameURL(t *testing.T) {
	pub := &publisher{}
	same := func(j *ats.Job) { j.URL = "https://jobs.example/same" }
	_, err := Run(context.Background(), deps(source{"acme": []ats.Job{job("1", same), job("2", same)}}, pub), "r1", contract.CrawlerRequest{})
	if err != nil || len(pub.got) != 1 {
		t.Fatalf("published %d, err = %v", len(pub.got), err)
	}
}

func TestEveryCompanyFailingIsAnError(t *testing.T) {
	_, err := Run(context.Background(), deps(source{"a": errors.New("down"), "b": errors.New("down")}, &publisher{}), "r1", contract.CrawlerRequest{})
	if !errors.Is(err, ErrAllCompaniesFailed) {
		t.Fatalf("err = %v", err)
	}
}

func TestOneCompanyFailingIsNotAnError(t *testing.T) {
	pub := &publisher{}
	res, err := Run(context.Background(), deps(source{"acme": []ats.Job{job("1")}, "broken": errors.New("HTTP 500")}, pub), "r1", contract.CrawlerRequest{})
	if err != nil || len(pub.got) != 1 || len(res.Errors) != 1 {
		t.Fatalf("err = %v, published = %d, errors = %+v", err, len(pub.got), res.Errors)
	}
}

func TestPublishFailureFailsTheRun(t *testing.T) {
	pub := &publisher{err: errors.New("sqs down")}
	res, err := Run(context.Background(), deps(source{"acme": []ats.Job{job("1"), job("2")}}, pub), "r1", contract.CrawlerRequest{})
	if err == nil || !strings.Contains(err.Error(), "1 of 2 messages enqueued") {
		t.Fatalf("err = %v", err)
	}
	if res.Response.Enqueued != 1 {
		t.Errorf("enqueued = %d", res.Response.Enqueued)
	}
}

func TestTopHoldsAtMostFive(t *testing.T) {
	var jobs []ats.Job
	for i := range 7 {
		jobs = append(jobs, job(strconv.Itoa(i)))
	}
	pub := &publisher{}
	res, err := Run(context.Background(), deps(source{"acme": jobs}, pub), "r1", contract.CrawlerRequest{})
	if err != nil || len(res.Response.Top) != 5 || len(pub.got) != 7 {
		t.Fatalf("top = %d, published = %d, err = %v", len(res.Response.Top), len(pub.got), err)
	}
}
