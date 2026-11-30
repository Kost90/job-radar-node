// Command lambda is the crawler function: EventBridge Scheduler → crawl → filter → SQS.
package main

import (
	"context"
	"encoding/json"
	"log/slog"
	"os"
	"time"

	"github.com/aws/aws-lambda-go/lambda"
	"github.com/aws/aws-lambda-go/lambdacontext"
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

// time kept back from the Lambda deadline to log the summary and return a response
const shutdownMargin = 10 * time.Second

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo})).
		With("service", "job-radar-crawler")

	// ---- init phase: once per execution environment; a misconfiguration fails the cold start ----
	fail := func(msg string, err error) {
		logger.Error(msg, "error", err.Error())
		os.Exit(1)
	}
	companies, profile, err := config.Load()
	if err != nil {
		fail("invalid config", err)
	}
	queueURL := os.Getenv("QUEUE_URL")
	if queueURL == "" {
		fail("missing env", errMissing("QUEUE_URL"))
	}
	awsCfg, err := awsconfig.LoadDefaultConfig(context.Background())
	if err != nil {
		fail("aws config", err)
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
		Publisher:   &queue.SQS{Client: sqs.NewFromConfig(awsCfg), QueueURL: queueURL},
		Concurrency: crawl.DefaultConcurrency,
	}

	// ---- invoke phase ----
	lambda.Start(func(ctx context.Context, payload json.RawMessage) (contract.CrawlerResponse, error) {
		runID := "local"
		if lc, ok := lambdacontext.FromContext(ctx); ok {
			runID = lc.AwsRequestID
		}
		log := logger.With("requestId", runID)

		req, err := contract.ParseCrawlerRequest(payload)
		if err != nil {
			log.Error("rejected request", "error", err.Error())
			return contract.CrawlerResponse{}, err
		}

		if deadline, ok := ctx.Deadline(); ok {
			var cancel context.CancelFunc
			ctx, cancel = context.WithDeadline(ctx, deadline.Add(-shutdownMargin))
			defer cancel()
		}

		res, err := run.Run(ctx, deps, runID, req)
		run.Log(log, res, err)
		return res.Response, err
	})
}

type errMissing string

func (e errMissing) Error() string { return string(e) + " is not set" }
