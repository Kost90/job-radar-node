// Command local runs the crawler on your machine.
//
//	go run ./cmd/local            crawl + filter, print a table (dry run: nothing is sent)
//	go run ./cmd/local -print     also write the job-matched messages as NDJSON to stdout,
//	                              e.g. | npm run dev -- --dry-run   (from the repo root)
//	go run ./cmd/local -send      send the messages to QUEUE_URL with your AWS credentials
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"text/tabwriter"

	awsconfig "github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/service/sqs"

	"github.com/Kost90/job-radar-node/crawler/internal/ats"
	"github.com/Kost90/job-radar-node/crawler/internal/config"
	"github.com/Kost90/job-radar-node/crawler/internal/contract"
	"github.com/Kost90/job-radar-node/crawler/internal/crawl"
	"github.com/Kost90/job-radar-node/crawler/internal/httpx"
	"github.com/Kost90/job-radar-node/crawler/internal/queue"
	"github.com/Kost90/job-radar-node/crawler/internal/run"
)

func main() {
	printNDJSON := flag.Bool("print", false, "write the messages as NDJSON to stdout")
	send := flag.Bool("send", false, "send the messages to QUEUE_URL (not a dry run)")
	flag.Parse()

	// everything human-readable goes to stderr, so stdout stays clean NDJSON
	logger := slog.New(slog.NewTextHandler(os.Stderr, nil))
	if err := realMain(*printNDJSON, *send); err != nil {
		logger.Error(err.Error())
		os.Exit(1)
	}
}

func realMain(printNDJSON, send bool) error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()

	companies, profile, err := config.Load()
	if err != nil {
		return err
	}
	client := httpx.New()
	deps := run.Deps{
		Companies: companies,
		Sources: map[ats.Name]ats.Source{
			ats.Greenhouse: ats.NewGreenhouse(client, ""),
			ats.Ashby:      ats.NewAshby(client, ""),
			ats.Workable:   ats.NewWorkable(client, ""),
		},
		Profile:     profile,
		Concurrency: crawl.DefaultConcurrency,
	}
	if send {
		queueURL := os.Getenv("QUEUE_URL")
		if queueURL == "" {
			return fmt.Errorf("-send needs QUEUE_URL")
		}
		awsCfg, err := awsconfig.LoadDefaultConfig(ctx)
		if err != nil {
			return err
		}
		deps.Publisher = &queue.SQS{Client: sqs.NewFromConfig(awsCfg), QueueURL: queueURL}
	}

	res, runErr := run.Run(ctx, deps, "local", contract.CrawlerRequest{DryRun: !send})

	w := tabwriter.NewWriter(os.Stderr, 0, 4, 2, ' ', 0)
	fmt.Fprintln(w, "SCORE\tCOMPANY\tTITLE\tLOCATION")
	for _, m := range res.Messages[:min(len(res.Messages), contract.MaxTop)] {
		fmt.Fprintf(w, "%d\t%s\t%s\t%s\n", m.Match.Score, m.Job.Company, m.Job.Title, m.Job.Location)
	}
	_ = w.Flush()
	for _, e := range res.Errors {
		fmt.Fprintf(os.Stderr, "FAILED %s/%s: %s\n", e.Company.ATS, e.Company.Slug, e.Message)
	}
	for _, m := range res.Invalid {
		fmt.Fprintf(os.Stderr, "DROPPED %s/%s/%s (breaks the contract): %s\n", m.ATS, m.Company, m.ID, m.Error)
	}
	r := res.Response
	fmt.Fprintf(os.Stderr, "fetched %d, matched %d, enqueued %d%s\n", r.Fetched, r.Matched, r.Enqueued,
		map[bool]string{true: " (dry run)", false: ""}[r.DryRun])

	if printNDJSON {
		enc := json.NewEncoder(os.Stdout)
		enc.SetEscapeHTML(false)
		for _, m := range res.Messages {
			if err := enc.Encode(m); err != nil {
				return err
			}
		}
	}
	return runErr
}
