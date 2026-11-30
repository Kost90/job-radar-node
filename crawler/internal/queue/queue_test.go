package queue

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"testing"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/sqs"
	"github.com/aws/aws-sdk-go-v2/service/sqs/types"

	"github.com/Kost90/job-radar-node/crawler/internal/contract"
)

func msg(id string) contract.JobMatchedV1 {
	return contract.JobMatchedV1{
		Contract: contract.JobMatched, Version: 1, RunID: "r1", CrawledAt: "2026-11-27T07:00:00Z",
		Job: contract.JobV1{
			Source: "greenhouse", Company: "acme", ID: id, Title: "Backend", Location: "London",
			URL: "https://a/" + id, Description: "typescript", UpdatedAt: "2026-11-26T07:00:00Z",
		},
		Match: contract.MatchV1{Score: 50, Reasons: []string{}},
	}
}

func msgs(n int) []contract.JobMatchedV1 {
	out := make([]contract.JobMatchedV1, n)
	for i := range out {
		out[i] = msg(strconv.Itoa(i))
	}
	return out
}

// fakeSQS fails the entries whose job id is in fail, once per call listed.
type fakeSQS struct {
	calls  [][]types.SendMessageBatchRequestEntry
	answer func(call int, entries []types.SendMessageBatchRequestEntry) (*sqs.SendMessageBatchOutput, error)
}

func (f *fakeSQS) SendMessageBatch(_ context.Context, in *sqs.SendMessageBatchInput, _ ...func(*sqs.Options)) (*sqs.SendMessageBatchOutput, error) {
	f.calls = append(f.calls, in.Entries)
	if f.answer != nil {
		return f.answer(len(f.calls), in.Entries)
	}
	return ok(in.Entries), nil
}

func ok(entries []types.SendMessageBatchRequestEntry) *sqs.SendMessageBatchOutput {
	out := &sqs.SendMessageBatchOutput{}
	for _, e := range entries {
		out.Successful = append(out.Successful, types.SendMessageBatchResultEntry{Id: e.Id})
	}
	return out
}

func TestBatchesOfTen(t *testing.T) {
	f := &fakeSQS{}
	sent, err := (&SQS{Client: f, QueueURL: "q"}).Publish(context.Background(), msgs(25))
	if err != nil || sent != 25 {
		t.Fatalf("sent = %d, err = %v", sent, err)
	}
	if len(f.calls) != 3 || len(f.calls[0]) != 10 || len(f.calls[2]) != 5 {
		t.Fatalf("batches = %d", len(f.calls))
	}
	e := f.calls[0][3]
	if aws.ToString(e.Id) != "3" {
		t.Errorf("entry id = %q", aws.ToString(e.Id))
	}
	if aws.ToString(e.MessageAttributes["contract"].StringValue) != "job-matched" || aws.ToString(e.MessageAttributes["version"].StringValue) != "1" {
		t.Errorf("attributes = %+v", e.MessageAttributes)
	}
	var body contract.JobMatchedV1
	if err := json.Unmarshal([]byte(aws.ToString(e.MessageBody)), &body); err != nil || body.Job.ID != "3" {
		t.Errorf("body = %+v, err = %v", body, err)
	}
}

func TestSplitsBatchesBySize(t *testing.T) {
	many := make([]contract.JobMatchedV1, 0, 40)
	for i := range 40 {
		m := msg(strconv.Itoa(i))
		m.Job.Description = strings.Repeat("é", contract.MaxDescription) // 16 KB of UTF-8 each
		many = append(many, m)
	}
	batches, err := batch(many)
	if err != nil {
		t.Fatal(err)
	}
	for i, b := range batches {
		size := 0
		for _, e := range b {
			size += len(aws.ToString(e.MessageBody))
		}
		if size > maxBatchBytes || len(b) > maxBatchEntries {
			t.Errorf("batch %d: %d entries, %d bytes", i, len(b), size)
		}
	}
	if len(batches) < 4 {
		t.Errorf("40 × 16 KB must need more than 4 batches, got %d", len(batches))
	}
}

func TestRetriesEntriesSQSFailedOnItsSide(t *testing.T) {
	f := &fakeSQS{answer: func(call int, entries []types.SendMessageBatchRequestEntry) (*sqs.SendMessageBatchOutput, error) {
		if call == 1 {
			out := ok(entries[1:])
			out.Failed = []types.BatchResultErrorEntry{{Id: entries[0].Id, Code: aws.String("InternalError"), SenderFault: false}}
			return out, nil
		}
		return ok(entries), nil
	}}
	sent, err := (&SQS{Client: f, QueueURL: "q"}).Publish(context.Background(), msgs(3))
	if err != nil || sent != 3 {
		t.Fatalf("sent = %d, err = %v", sent, err)
	}
	if len(f.calls) != 2 || len(f.calls[1]) != 1 || aws.ToString(f.calls[1][0].Id) != "0" {
		t.Errorf("the retry must resend only the failed entry: %+v", f.calls)
	}
}

func TestGivesUpAfterOneRetry(t *testing.T) {
	f := &fakeSQS{answer: func(_ int, entries []types.SendMessageBatchRequestEntry) (*sqs.SendMessageBatchOutput, error) {
		out := ok(entries[1:])
		out.Failed = []types.BatchResultErrorEntry{{Id: entries[0].Id, Code: aws.String("InternalError"), Message: aws.String("try later")}}
		return out, nil
	}}
	sent, err := (&SQS{Client: f, QueueURL: "q"}).Publish(context.Background(), msgs(2))
	if err == nil || !strings.Contains(err.Error(), "InternalError: try later") {
		t.Fatalf("err = %v", err)
	}
	if sent != 1 || len(f.calls) != 2 {
		t.Errorf("sent = %d, calls = %d", sent, len(f.calls))
	}
}

func TestSenderFaultIsNotRetried(t *testing.T) {
	f := &fakeSQS{answer: func(_ int, entries []types.SendMessageBatchRequestEntry) (*sqs.SendMessageBatchOutput, error) {
		return &sqs.SendMessageBatchOutput{Failed: []types.BatchResultErrorEntry{{Id: entries[0].Id, Code: aws.String("InvalidMessageContents"), SenderFault: true}}}, nil
	}}
	_, err := (&SQS{Client: f, QueueURL: "q"}).Publish(context.Background(), msgs(1))
	if err == nil || len(f.calls) != 1 {
		t.Fatalf("err = %v, calls = %d", err, len(f.calls))
	}
}

func TestCallErrorStillTriesTheOtherBatches(t *testing.T) {
	f := &fakeSQS{answer: func(call int, entries []types.SendMessageBatchRequestEntry) (*sqs.SendMessageBatchOutput, error) {
		if call == 1 {
			return nil, errors.New("AccessDenied")
		}
		return ok(entries), nil
	}}
	sent, err := (&SQS{Client: f, QueueURL: "q"}).Publish(context.Background(), msgs(15))
	if err == nil || sent != 5 {
		t.Fatalf("sent = %d, err = %v", sent, err)
	}
}

func TestRefusesAMessageThatBreaksTheContract(t *testing.T) {
	bad := msgs(2)
	bad[1].Job.URL = "ftp://nope"
	f := &fakeSQS{}
	if _, err := (&SQS{Client: f, QueueURL: "q"}).Publish(context.Background(), bad); err == nil || len(f.calls) != 0 {
		t.Fatalf("err = %v, calls = %d", err, len(f.calls))
	}
}

func TestEscapesCharactersSQSRefuses(t *testing.T) {
	m := msg("1")
	m.Job.Title = "Backend ￾ Engineer ￿"
	body, err := marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	if strings.ContainsRune(string(body), '￾') || strings.ContainsRune(string(body), '￿') {
		t.Fatal("raw U+FFFE/U+FFFF left in the body")
	}
	var back contract.JobMatchedV1
	if err := json.Unmarshal(body, &back); err != nil || back.Job.Title != m.Job.Title {
		t.Errorf("round trip: %q, err = %v", back.Job.Title, err)
	}
}
