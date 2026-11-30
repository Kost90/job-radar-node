// Package httpx is the crawler's only way to call an HTTP API. It follows the same rules as
// src/lib/http.ts in the Node processor: a timeout on every request, retries with exponential
// backoff and full jitter for what can succeed next time, Retry-After, and errors that say what the API answered.
package httpx

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	DefaultTimeout   = 15 * time.Second
	DefaultRetries   = 2 // extra attempts after the first one
	DefaultBaseDelay = 500 * time.Millisecond
	// MaxBody caps what one response may hold: a runaway response must not take the Lambda's memory.
	MaxBody      = 20 << 20
	maxErrorBody = 500
	UserAgent    = "job-radar/0.1 (personal project)"
)

// HTTPError is a non-2xx answer.
type HTTPError struct {
	Status int
	// Label is safe to log: callers pass a label instead of a URL that holds a secret.
	Label      string
	RetryAfter time.Duration // 0 when the server sent none
	Body       string        // first 500 bytes of the error response: the API usually says what was wrong
}

func (e *HTTPError) Error() string {
	if e.Body != "" {
		return fmt.Sprintf("HTTP %d for %s: %s", e.Status, e.Label, e.Body)
	}
	return fmt.Sprintf("HTTP %d for %s", e.Status, e.Label)
}

// Client sends GET requests for JSON. The zero value is not usable; use New.
type Client struct {
	HTTP      *http.Client
	Timeout   time.Duration
	Retries   int
	BaseDelay time.Duration
	// Jitter returns a number in [0, 1); replaced in tests for a deterministic backoff.
	Jitter func() float64
}

// New returns a client with the defaults above.
func New() *Client {
	return &Client{
		// no Client.Timeout: every request gets its own context deadline instead
		HTTP:      &http.Client{Transport: http.DefaultTransport.(*http.Transport).Clone()},
		Timeout:   DefaultTimeout,
		Retries:   DefaultRetries,
		BaseDelay: DefaultBaseDelay,
		Jitter:    rand.Float64,
	}
}

// Options for one call.
type Options struct {
	// Label is what errors show instead of the URL. Defaults to the URL.
	Label   string
	Headers map[string]string
}

// GetJSON fetches url and decodes the JSON body into out. It returns when the parent context is done,
// including while it waits between retries.
func (c *Client) GetJSON(ctx context.Context, url string, out any, opts Options) error {
	label := opts.Label
	if label == "" {
		label = url
	}
	body, err := c.withRetry(ctx, func() ([]byte, error) { return c.once(ctx, url, label, opts.Headers) })
	if err != nil {
		return err
	}
	if err := json.Unmarshal(body, out); err != nil {
		return fmt.Errorf("decode %s: %w", label, err) // the same bytes would fail again: no retry
	}
	return nil
}

func (c *Client) once(parent context.Context, url, label string, headers map[string]string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(parent, c.Timeout)
	defer cancel()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", UserAgent)
	req.Header.Set("Accept", "application/json")
	for k, v := range headers {
		req.Header.Set(k, v)
	}

	res, err := c.HTTP.Do(req)
	if err != nil {
		return nil, &transportError{label: label, err: err}
	}
	defer res.Body.Close()

	if res.StatusCode < 200 || res.StatusCode > 299 {
		raw, _ := io.ReadAll(io.LimitReader(res.Body, maxErrorBody))
		_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, MaxBody)) // drain, so the connection can be reused
		return nil, &HTTPError{
			Status:     res.StatusCode,
			Label:      label,
			RetryAfter: retryAfter(res.Header.Get("Retry-After")),
			Body:       validPrefix(raw),
		}
	}

	body, err := io.ReadAll(io.LimitReader(res.Body, MaxBody+1))
	if err != nil {
		return nil, &transportError{label: label, err: err} // the connection broke mid-body: worth a retry
	}
	if len(body) > MaxBody {
		return nil, fmt.Errorf("response of %s is over %d MiB", label, MaxBody>>20)
	}
	return body, nil
}

func (c *Client) withRetry(ctx context.Context, fn func() ([]byte, error)) ([]byte, error) {
	for attempt := 0; ; attempt++ {
		body, err := fn()
		if err == nil {
			return body, nil
		}
		if attempt >= c.Retries || ctx.Err() != nil || !IsRetryable(err) {
			return nil, err
		}
		// exponential backoff with "full jitter": a random delay in [0, base * 2^attempt)
		wait := time.Duration(c.Jitter() * float64(c.BaseDelay) * float64(int64(1)<<attempt))
		var he *HTTPError
		if errors.As(err, &he) && he.RetryAfter > wait {
			wait = he.RetryAfter
		}
		if err := sleep(ctx, wait); err != nil {
			return nil, err // an aborted run stops waiting at once
		}
	}
}

// IsRetryable is true only for what can succeed next time: 408, 429, 5xx, network errors and timeouts.
func IsRetryable(err error) bool {
	var he *HTTPError
	if errors.As(err, &he) {
		return he.Status == http.StatusRequestTimeout || he.Status == http.StatusTooManyRequests || he.Status >= 500
	}
	var te *transportError
	return errors.As(err, &te)
}

// transportError is a failure below HTTP: DNS, TCP, TLS, the per-request timeout, a body cut short.
type transportError struct {
	label string
	err   error
}

func (e *transportError) Error() string {
	return fmt.Sprintf("request to %s failed: %v", e.label, e.err)
}
func (e *transportError) Unwrap() error { return e.err }

// retryAfter reads the seconds form of Retry-After; the HTTP-date form is ignored, as in http.ts.
func retryAfter(v string) time.Duration {
	s, err := strconv.ParseFloat(v, 64)
	if err != nil || s <= 0 {
		return 0
	}
	// no Duration overflow; the context deadline ends a longer wait anyway
	return time.Duration(min(s, 3600) * float64(time.Second))
}

// validPrefix replaces a rune cut in half by the 500-byte limit, and any other invalid byte.
func validPrefix(b []byte) string {
	return strings.ToValidUTF8(string(b), string(utf8.RuneError))
}

func sleep(ctx context.Context, d time.Duration) error {
	if d <= 0 {
		return ctx.Err()
	}
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}
