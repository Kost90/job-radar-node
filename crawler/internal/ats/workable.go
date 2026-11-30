package ats

import (
	"context"
	"net/url"
	"strings"

	"github.com/Kost90/job-radar-node/crawler/internal/htmltext"
	"github.com/Kost90/job-radar-node/crawler/internal/httpx"
)

const workableBase = "https://www.workable.com/api/accounts"

type workableResponse struct {
	Jobs *[]struct {
		Shortcode     *string `json:"shortcode"`
		Title         *string `json:"title"`
		PublishedOn   *string `json:"published_on"`
		URL           *string `json:"url"`
		City          *string `json:"city"`
		State         *string `json:"state"`
		Country       *string `json:"country"`
		Telecommuting *bool   `json:"telecommuting"`
		Description   *string `json:"description"`
	} `json:"jobs"`
}

type workable struct {
	http *httpx.Client
	base string
}

// NewWorkable returns the Workable accounts API source. base is empty in production; tests pass a test server.
func NewWorkable(c *httpx.Client, base string) Source {
	if base == "" {
		base = workableBase
	}
	return &workable{http: c, base: base}
}

func (w *workable) Name() Name { return Workable }

func (w *workable) FetchJobs(ctx context.Context, board string) ([]Job, error) {
	var data workableResponse
	if err := w.http.GetJSON(ctx, w.base+"/"+url.PathEscape(board)+"?details=true", &data, httpx.Options{}); err != nil {
		return nil, err
	}
	var f fields
	if data.Jobs == nil {
		f.missing = append(f.missing, "jobs")
		return nil, f.err(board)
	}

	jobs := make([]Job, 0, len(*data.Jobs))
	for i, j := range *data.Jobs {
		var parts []string
		for _, p := range []*string{j.City, j.State, j.Country} {
			if s := opt(p); s != "" {
				parts = append(parts, s)
			}
		}
		location := strings.Join(parts, ", ")
		if location == "" && j.Telecommuting != nil && *j.Telecommuting {
			location = "Remote"
		}
		jobs = append(jobs, Job{
			Source:      Workable,
			Company:     board,
			ID:          f.str(i, "shortcode", j.Shortcode),
			Title:       f.str(i, "title", j.Title),
			Location:    location,
			URL:         f.str(i, "url", j.URL),
			Description: htmltext.ToText(opt(j.Description)),
			UpdatedAt:   parseTime(f.str(i, "published_on", j.PublishedOn)),
		})
	}
	if err := f.err(board); err != nil {
		return nil, err
	}
	return jobs, nil
}
