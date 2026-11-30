package ats

import (
	"context"
	"net/url"

	"github.com/Kost90/job-radar-node/crawler/internal/httpx"
)

const ashbyBase = "https://api.ashbyhq.com/posting-api/job-board"

type ashbyResponse struct {
	Jobs *[]struct {
		ID               *string `json:"id"`
		Title            *string `json:"title"`
		PublishedAt      *string `json:"publishedAt"`
		JobURL           *string `json:"jobUrl"`
		Location         *string `json:"location"`
		IsListed         *bool   `json:"isListed"`
		DescriptionPlain *string `json:"descriptionPlain"`
	} `json:"jobs"`
}

type ashby struct {
	http *httpx.Client
	base string
}

// NewAshby returns the Ashby posting API source. base is empty in production; tests pass a test server.
func NewAshby(c *httpx.Client, base string) Source {
	if base == "" {
		base = ashbyBase
	}
	return &ashby{http: c, base: base}
}

func (a *ashby) Name() Name { return Ashby }

func (a *ashby) FetchJobs(ctx context.Context, board string) ([]Job, error) {
	var data ashbyResponse
	if err := a.http.GetJSON(ctx, a.base+"/"+url.PathEscape(board), &data, httpx.Options{}); err != nil {
		return nil, err
	}
	var f fields
	if data.Jobs == nil {
		f.missing = append(f.missing, "jobs")
		return nil, f.err(board)
	}

	jobs := make([]Job, 0, len(*data.Jobs))
	for i, j := range *data.Jobs {
		job := Job{
			Source:      Ashby,
			Company:     board,
			ID:          f.str(i, "id", j.ID),
			Title:       f.str(i, "title", j.Title),
			Location:    f.str(i, "location", j.Location),
			URL:         f.str(i, "jobUrl", j.JobURL),
			Description: opt(j.DescriptionPlain),
			UpdatedAt:   parseTime(f.str(i, "publishedAt", j.PublishedAt)),
		}
		if j.IsListed != nil && !*j.IsListed {
			continue // unlisted = reachable by direct link only
		}
		jobs = append(jobs, job)
	}
	if err := f.err(board); err != nil {
		return nil, err
	}
	return jobs, nil
}
