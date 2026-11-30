package ats

import (
	"context"
	"net/url"
	"strconv"

	"github.com/Kost90/job-radar-node/crawler/internal/htmltext"
	"github.com/Kost90/job-radar-node/crawler/internal/httpx"
)

const greenhouseBase = "https://boards-api.greenhouse.io/v1/boards"

type greenhouseResponse struct {
	Jobs *[]struct {
		ID          *int64  `json:"id"`
		Title       *string `json:"title"`
		UpdatedAt   *string `json:"updated_at"`
		AbsoluteURL *string `json:"absolute_url"`
		Content     *string `json:"content"`
		Location    *struct {
			Name *string `json:"name"`
		} `json:"location"`
	} `json:"jobs"`
}

type greenhouse struct {
	http *httpx.Client
	base string
}

// NewGreenhouse returns the Greenhouse board API source. base is empty in production; tests pass a test server.
func NewGreenhouse(c *httpx.Client, base string) Source {
	if base == "" {
		base = greenhouseBase
	}
	return &greenhouse{http: c, base: base}
}

func (g *greenhouse) Name() Name { return Greenhouse }

func (g *greenhouse) FetchJobs(ctx context.Context, board string) ([]Job, error) {
	u := g.base + "/" + url.PathEscape(board) + "/jobs?content=true"
	var data greenhouseResponse
	if err := g.http.GetJSON(ctx, u, &data, httpx.Options{}); err != nil {
		return nil, err
	}
	var f fields
	if data.Jobs == nil {
		f.missing = append(f.missing, "jobs")
		return nil, f.err(board)
	}

	jobs := make([]Job, 0, len(*data.Jobs))
	for i, j := range *data.Jobs {
		if j.ID == nil {
			f.missing = append(f.missing, "jobs["+strconv.Itoa(i)+"].id")
		}
		var location *string
		if j.Location != nil {
			location = j.Location.Name
		}
		job := Job{
			Source:      Greenhouse,
			Company:     board,
			Title:       f.str(i, "title", j.Title),
			Location:    f.str(i, "location.name", location),
			URL:         f.str(i, "absolute_url", j.AbsoluteURL),
			Description: htmltext.ToText(opt(j.Content)),
			UpdatedAt:   parseTime(f.str(i, "updated_at", j.UpdatedAt)),
		}
		if j.ID != nil {
			job.ID = strconv.FormatInt(*j.ID, 10)
		}
		jobs = append(jobs, job)
	}
	if err := f.err(board); err != nil {
		return nil, err
	}
	return jobs, nil
}
