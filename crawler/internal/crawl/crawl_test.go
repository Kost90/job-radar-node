package crawl

import (
	"context"
	"errors"
	"slices"
	"strconv"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Kost90/job-radar-node/crawler/internal/ats"
	"github.com/Kost90/job-radar-node/crawler/internal/config"
)

type fake struct {
	fetch func(board string) ([]ats.Job, error)
}

func (f fake) Name() ats.Name { return ats.Greenhouse }
func (f fake) FetchJobs(_ context.Context, board string) ([]ats.Job, error) {
	return f.fetch(board)
}

func all(s ats.Source) map[ats.Name]ats.Source {
	return map[ats.Name]ats.Source{ats.Greenhouse: s, ats.Ashby: s, ats.Workable: s}
}

func TestCollectsJobsAndPerCompanyErrors(t *testing.T) {
	src := fake{fetch: func(board string) ([]ats.Job, error) {
		if board == "broken" {
			return nil, errors.New("boom")
		}
		return []ats.Job{{Company: board}}, nil
	}}
	companies := []config.Company{{ATS: ats.Greenhouse, Slug: "a"}, {ATS: ats.Greenhouse, Slug: "broken"}, {ATS: ats.Ashby, Slug: "b"}}

	r := Crawl(context.Background(), companies, all(src), 4)

	var got []string
	for _, j := range r.Jobs {
		got = append(got, j.Company)
	}
	if !slices.Equal(got, []string{"a", "b"}) {
		t.Errorf("jobs = %v, want [a b] in config order", got)
	}
	if len(r.Errors) != 1 || r.Errors[0].Company.Slug != "broken" || r.Errors[0].Message != "boom" {
		t.Errorf("errors = %+v", r.Errors)
	}
}

func TestUnknownSourceIsAnError(t *testing.T) {
	r := Crawl(context.Background(), []config.Company{{ATS: "lever", Slug: "x"}}, map[ats.Name]ats.Source{}, 1)
	if len(r.Errors) != 1 {
		t.Fatalf("errors = %+v", r.Errors)
	}
}

func TestNeverRunsMoreThanConcurrency(t *testing.T) {
	var active, peak atomic.Int32
	src := fake{fetch: func(board string) ([]ats.Job, error) {
		n := active.Add(1)
		for {
			p := peak.Load()
			if n <= p || peak.CompareAndSwap(p, n) {
				break
			}
		}
		time.Sleep(10 * time.Millisecond)
		active.Add(-1)
		return []ats.Job{{Company: board}}, nil
	}}
	var companies []config.Company
	for i := range 10 {
		companies = append(companies, config.Company{ATS: ats.Greenhouse, Slug: "c" + strconv.Itoa(i)})
	}

	r := Crawl(context.Background(), companies, all(src), 3)

	if peak.Load() != 3 {
		t.Errorf("peak concurrency = %d, want 3", peak.Load())
	}
	if len(r.Jobs) != 10 {
		t.Errorf("jobs = %d", len(r.Jobs))
	}
}
