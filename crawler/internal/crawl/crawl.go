// Package crawl fetches every configured board, a few at a time. It ports src/crawl.ts.
package crawl

import (
	"context"
	"fmt"
	"sync"

	"github.com/Kost90/job-radar-node/crawler/internal/ats"
	"github.com/Kost90/job-radar-node/crawler/internal/config"
)

// DefaultConcurrency is how many boards are fetched at once.
const DefaultConcurrency = 4

// Error is one board that could not be fetched; the others still count.
type Error struct {
	Company config.Company
	Message string
}

// Result keeps jobs in the order of the companies list.
type Result struct {
	Jobs   []ats.Job
	Errors []Error
}

// Crawl never fails as a whole: a failing board becomes an Error and the run goes on.
func Crawl(ctx context.Context, companies []config.Company, sources map[ats.Name]ats.Source, concurrency int) Result {
	if concurrency < 1 {
		concurrency = DefaultConcurrency
	}
	type outcome struct {
		jobs []ats.Job
		err  error
	}
	outcomes := make([]outcome, len(companies))
	sem := make(chan struct{}, concurrency)
	var wg sync.WaitGroup

	for i, c := range companies {
		wg.Add(1)
		go func() {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			src, ok := sources[c.ATS]
			if !ok {
				outcomes[i] = outcome{err: fmt.Errorf("no source for ats %q", c.ATS)}
				return
			}
			jobs, err := src.FetchJobs(ctx, c.Slug)
			outcomes[i] = outcome{jobs: jobs, err: err}
		}()
	}
	wg.Wait()

	var r Result
	for i, o := range outcomes {
		if o.err != nil {
			r.Errors = append(r.Errors, Error{Company: companies[i], Message: o.err.Error()})
			continue
		}
		r.Jobs = append(r.Jobs, o.jobs...)
	}
	return r
}
