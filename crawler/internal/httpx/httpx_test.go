package httpx

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// server answers with the statuses in order (the last one repeats) and counts the requests.
func server(t *testing.T, handler func(n int32, w http.ResponseWriter, r *http.Request)) (*httptest.Server, *atomic.Int32) {
	t.Helper()
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		handler(calls.Add(1), w, r)
	}))
	t.Cleanup(srv.Close)
	return srv, &calls
}

func fast() *Client {
	c := New()
	c.BaseDelay = time.Millisecond
	c.Jitter = func() float64 { return 0.5 }
	return c
}

func statuses(codes ...int) func(int32, http.ResponseWriter, *http.Request) {
	return func(n int32, w http.ResponseWriter, _ *http.Request) {
		code := codes[min(int(n), len(codes))-1]
		w.WriteHeader(code)
		if code == 200 {
			_, _ = w.Write([]byte(`{"ok":true}`))
		} else {
			_, _ = w.Write([]byte("down"))
		}
	}
}

func get(t *testing.T, c *Client, url string) (map[string]bool, error) {
	t.Helper()
	var out map[string]bool
	err := c.GetJSON(context.Background(), url, &out, Options{})
	return out, err
}

func TestRetries(t *testing.T) {
	cases := []struct {
		name      string
		codes     []int
		wantCalls int32
		wantErr   int // 0 = success
	}{
		{"503 then success", []int{503, 200}, 2, 0},
		{"408 then success", []int{408, 200}, 2, 0},
		{"429 then success", []int{429, 200}, 2, 0},
		{"404 is not retried", []int{404}, 1, 404},
		{"400 is not retried", []int{400}, 1, 400},
		{"gives up after 1 + 2 attempts", []int{500}, 3, 500},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			srv, calls := server(t, statuses(tc.codes...))
			out, err := get(t, fast(), srv.URL)
			if calls.Load() != tc.wantCalls {
				t.Errorf("calls = %d, want %d", calls.Load(), tc.wantCalls)
			}
			if tc.wantErr == 0 {
				if err != nil || !out["ok"] {
					t.Fatalf("out = %v, err = %v", out, err)
				}
				return
			}
			var he *HTTPError
			if !errors.As(err, &he) || he.Status != tc.wantErr {
				t.Fatalf("err = %v, want HTTP %d", err, tc.wantErr)
			}
		})
	}
}

func TestErrorKeepsTheBodyAndTheLabel(t *testing.T) {
	srv, _ := server(t, func(_ int32, w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(400)
		_, _ = w.Write([]byte(`{"error":"bad schema"}` + strings.Repeat("x", 1000)))
	})
	var out any
	err := fast().GetJSON(context.Background(), srv.URL+"/secret-token", &out, Options{Label: "telegram"})
	var he *HTTPError
	if !errors.As(err, &he) {
		t.Fatal(err)
	}
	if !strings.HasPrefix(err.Error(), `HTTP 400 for telegram: {"error":"bad schema"}`) {
		t.Errorf("message = %.80q", err.Error())
	}
	if strings.Contains(err.Error(), "secret-token") {
		t.Error("the label must replace the URL")
	}
	if len(he.Body) != maxErrorBody {
		t.Errorf("body is %d bytes, want %d", len(he.Body), maxErrorBody)
	}
}

func TestSendsUserAgentAndAccept(t *testing.T) {
	srv, _ := server(t, func(_ int32, w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("User-Agent") != UserAgent || r.Header.Get("Accept") != "application/json" {
			w.WriteHeader(400)
			return
		}
		_, _ = w.Write([]byte(`{"ok":true}`))
	})
	if _, err := get(t, fast(), srv.URL); err != nil {
		t.Fatal(err)
	}
}

func TestHonoursRetryAfter(t *testing.T) {
	srv, _ := server(t, func(n int32, w http.ResponseWriter, _ *http.Request) {
		if n == 1 {
			w.Header().Set("Retry-After", "1")
			w.WriteHeader(429)
			return
		}
		_, _ = w.Write([]byte(`{"ok":true}`))
	})
	start := time.Now()
	if _, err := get(t, fast(), srv.URL); err != nil {
		t.Fatal(err)
	}
	if waited := time.Since(start); waited < time.Second {
		t.Errorf("waited %v, Retry-After asked for 1s", waited)
	}
}

func TestRetryAfterParsing(t *testing.T) {
	cases := map[string]time.Duration{"": 0, "2": 2 * time.Second, "0.5": 500 * time.Millisecond, "-1": 0, "Wed, 21 Oct 2015 07:28:00 GMT": 0, "99999999999": time.Hour}
	for in, want := range cases {
		if got := retryAfter(in); got != want {
			t.Errorf("retryAfter(%q) = %v, want %v", in, got, want)
		}
	}
}

func TestPerRequestTimeoutIsRetried(t *testing.T) {
	srv, calls := server(t, func(n int32, w http.ResponseWriter, r *http.Request) {
		if n == 1 {
			select {
			case <-time.After(time.Second):
			case <-r.Context().Done():
			}
			return
		}
		_, _ = w.Write([]byte(`{"ok":true}`))
	})
	c := fast()
	c.Timeout = 50 * time.Millisecond
	if _, err := get(t, c, srv.URL); err != nil {
		t.Fatal(err)
	}
	if calls.Load() != 2 {
		t.Errorf("calls = %d, want 2", calls.Load())
	}
}

func TestStopsWaitingWhenTheCallerCancels(t *testing.T) {
	srv, calls := server(t, statuses(503))
	c := fast()
	c.BaseDelay = time.Minute // the backoff would wait ~30s
	ctx, cancel := context.WithCancel(context.Background())
	time.AfterFunc(50*time.Millisecond, cancel)

	start := time.Now()
	var out any
	err := c.GetJSON(ctx, srv.URL, &out, Options{})
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("err = %v, want context.Canceled", err)
	}
	if time.Since(start) > 5*time.Second || calls.Load() != 1 {
		t.Errorf("took %v with %d calls; cancel must end the backoff at once", time.Since(start), calls.Load())
	}
}

func TestBadJSONIsNotRetried(t *testing.T) {
	srv, calls := server(t, func(_ int32, w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte("<html>")) })
	_, err := get(t, fast(), srv.URL)
	if err == nil || !strings.Contains(err.Error(), "decode") || calls.Load() != 1 {
		t.Fatalf("err = %v, calls = %d", err, calls.Load())
	}
}

func TestIsRetryable(t *testing.T) {
	cases := []struct {
		err  error
		want bool
	}{
		{&HTTPError{Status: 500}, true},
		{&HTTPError{Status: 529}, true},
		{&HTTPError{Status: 429}, true},
		{&HTTPError{Status: 408}, true},
		{&HTTPError{Status: 404}, false},
		{&transportError{err: errors.New("connection reset")}, true},
		{errors.New("decode: bad json"), false},
	}
	for _, tc := range cases {
		if got := IsRetryable(tc.err); got != tc.want {
			t.Errorf("IsRetryable(%v) = %v, want %v", tc.err, got, tc.want)
		}
	}
}
