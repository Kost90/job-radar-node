// Command local runs the crawler on your machine.
//
//	go run ./cmd/local            crawl + filter, print a table (dry run: nothing is sent)
//	go run ./cmd/local -print     also write the job-matched messages as NDJSON to stdout,
//	                              e.g. | npm run dev -- --dry-run   (from the repo root)
//	go run ./cmd/local -out f     also save the messages as NDJSON to file f (atomically; `npm run crawl`
//	                              uses -out ../jobs.ndjson, the repo root, since -C crawler is the working dir)
//	go run ./cmd/local -send      send the messages to QUEUE_URL with your AWS credentials
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/signal"
	"path/filepath"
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
	out := flag.String("out", "", "save the messages as NDJSON to this file")
	flag.Parse()

	// everything human-readable goes to stderr, so stdout stays clean NDJSON
	logger := slog.New(slog.NewTextHandler(os.Stderr, nil))
	if err := realMain(*printNDJSON, *send, *out); err != nil {
		logger.Error(err.Error())
		os.Exit(1)
	}
}

func realMain(printNDJSON, send bool, out string) error {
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
	// read right after the crawl: Ctrl+C fails only the boards still running, so the run itself can look fine
	interrupted := ctx.Err()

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
		if err := writeNDJSON(os.Stdout, res.Messages); err != nil {
			return err
		}
	}
	if out != "" {
		abs, _ := filepath.Abs(out)
		if shouldSave(runErr, interrupted, len(res.Messages)) {
			if err := saveNDJSON(out, res.Messages); err != nil {
				return err
			}
			fmt.Fprintf(os.Stderr, "saved %d jobs to %s\n", len(res.Messages), abs)
		} else {
			fmt.Fprintf(os.Stderr, "%s left unchanged\n", abs)
		}
	}
	if interrupted != nil {
		// non-zero exit, so `npm run crawl:score` does not go on to score
		return fmt.Errorf("crawl interrupted: %w", interrupted)
	}
	return runErr
}

// shouldSave reports whether a crawl is complete enough to replace the saved file: not an interrupted
// crawl (its results are partial) and not a run that failed with nothing to show (every board down).
// Some boards failing is fine: that is a warning, as in the Lambda.
func shouldSave(runErr, interrupted error, messages int) bool {
	if interrupted != nil {
		return false
	}
	return runErr == nil || messages > 0
}

func writeNDJSON(w io.Writer, msgs []contract.JobMatchedV1) error {
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	for _, m := range msgs {
		if err := enc.Encode(m); err != nil {
			return err
		}
	}
	return nil
}

// saveNDJSON writes to a temp file next to path and renames it over path, so a failed write
// never leaves a half-written or truncated file behind.
func saveNDJSON(path string, msgs []contract.JobMatchedV1) (err error) {
	tmp, err := os.CreateTemp(filepath.Dir(path), ".jobs-*.ndjson")
	if err != nil {
		return err
	}
	defer func() {
		if err != nil {
			_ = tmp.Close()
			_ = os.Remove(tmp.Name())
		}
	}()
	if err = writeNDJSON(tmp, msgs); err != nil {
		return err
	}
	if err = tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}
