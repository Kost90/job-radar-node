// Package queue sends job-matched messages to SQS.
package queue

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/sqs"
	"github.com/aws/aws-sdk-go-v2/service/sqs/types"

	"github.com/Kost90/job-radar-node/crawler/internal/contract"
)

const (
	maxBatchEntries = 10        // SQS limit for SendMessageBatch
	maxBatchBytes   = 200 << 10 // under the 256 KiB batch payload limit, with room for attributes
	callTimeout     = 10 * time.Second
)

// Publisher puts messages on the queue and reports how many were accepted.
type Publisher interface {
	Publish(ctx context.Context, msgs []contract.JobMatchedV1) (int, error)
}

// SQSAPI is the part of the SQS client the publisher uses; tests pass a fake.
type SQSAPI interface {
	SendMessageBatch(ctx context.Context, in *sqs.SendMessageBatchInput, opts ...func(*sqs.Options)) (*sqs.SendMessageBatchOutput, error)
}

// SQS publishes with SendMessageBatch. Entries SQS rejects are retried once; what still fails is an error,
// so the invocation fails and Lambda's async retry runs the crawl again (the processor's claim drops repeats).
type SQS struct {
	Client   SQSAPI
	QueueURL string
}

func (p *SQS) Publish(ctx context.Context, msgs []contract.JobMatchedV1) (int, error) {
	batches, err := batch(msgs)
	if err != nil {
		return 0, err
	}
	sent := 0
	var errs []error
	for _, entries := range batches {
		n, err := p.send(ctx, entries)
		sent += n
		if err != nil {
			errs = append(errs, err)
		}
	}
	return sent, errors.Join(errs...)
}

// send delivers one batch, retrying the entries SQS failed for a reason on its side.
func (p *SQS) send(ctx context.Context, entries []types.SendMessageBatchRequestEntry) (int, error) {
	sent := 0
	for attempt := 0; attempt < 2 && len(entries) > 0; attempt++ {
		callCtx, cancel := context.WithTimeout(ctx, callTimeout)
		out, err := p.Client.SendMessageBatch(callCtx, &sqs.SendMessageBatchInput{QueueUrl: &p.QueueURL, Entries: entries})
		cancel()
		if err != nil {
			// the SDK has already retried transport errors and throttling
			return sent, fmt.Errorf("sqs SendMessageBatch: %w", err)
		}
		sent += len(out.Successful)
		if len(out.Failed) == 0 {
			return sent, nil
		}
		retry, rejected := retryable(entries, out.Failed)
		if len(rejected) > 0 {
			return sent, fmt.Errorf("sqs rejected %d messages: %s", len(rejected), describe(rejected[0]))
		}
		entries = retry
		if attempt == 1 {
			return sent, fmt.Errorf("sqs failed %d messages twice: %s", len(out.Failed), describe(out.Failed[0]))
		}
	}
	return sent, nil
}

// retryable splits failed entries: SenderFault means the message itself is wrong and would fail again.
func retryable(entries []types.SendMessageBatchRequestEntry, failed []types.BatchResultErrorEntry) (retry []types.SendMessageBatchRequestEntry, rejected []types.BatchResultErrorEntry) {
	byID := make(map[string]types.SendMessageBatchRequestEntry, len(entries))
	for _, e := range entries {
		byID[aws.ToString(e.Id)] = e
	}
	for _, f := range failed {
		if f.SenderFault {
			rejected = append(rejected, f)
			continue
		}
		if e, ok := byID[aws.ToString(f.Id)]; ok {
			retry = append(retry, e)
		}
	}
	return retry, rejected
}

func describe(f types.BatchResultErrorEntry) string {
	return aws.ToString(f.Code) + ": " + aws.ToString(f.Message)
}

// marshal encodes a message as SQS accepts it. json.Marshal already escapes control characters and
// replaces invalid UTF-8; SQS also refuses the non-characters U+FFFE and U+FFFF, so they are written as
// JSON escapes: the same text after parsing, and the body stays inside the allowed character set.
func marshal(m contract.JobMatchedV1) ([]byte, error) {
	body, err := json.Marshal(m)
	if err != nil {
		return nil, err
	}
	for _, r := range []rune{0xFFFE, 0xFFFF} {
		escaped := fmt.Appendf([]byte{0x5c}, "u%04x", r) // 0x5c is a backslash: six ASCII characters, backslash u f f f e
		body = bytes.ReplaceAll(body, []byte(string(r)), escaped)
	}
	return body, nil
}

// batch validates and marshals the messages and groups them under the SQS batch limits.
func batch(msgs []contract.JobMatchedV1) ([][]types.SendMessageBatchRequestEntry, error) {
	var (
		batches [][]types.SendMessageBatchRequestEntry
		current []types.SendMessageBatchRequestEntry
		size    int
	)
	for i, m := range msgs {
		if err := m.Validate(); err != nil {
			return nil, fmt.Errorf("message %d breaks the job-matched contract: %w", i, err)
		}
		body, err := marshal(m)
		if err != nil {
			return nil, err
		}
		if len(current) == maxBatchEntries || (len(current) > 0 && size+len(body) > maxBatchBytes) {
			batches = append(batches, current)
			current, size = nil, 0
		}
		current = append(current, types.SendMessageBatchRequestEntry{
			Id:          aws.String(strconv.Itoa(len(current))), // unique within the batch
			MessageBody: aws.String(string(body)),
			MessageAttributes: map[string]types.MessageAttributeValue{
				"contract": {DataType: aws.String("String"), StringValue: aws.String(contract.JobMatched)},
				"version":  {DataType: aws.String("Number"), StringValue: aws.String(strconv.Itoa(contract.JobMatchedVersion))},
			},
		})
		size += len(body)
	}
	if len(current) > 0 {
		batches = append(batches, current)
	}
	return batches, nil
}
