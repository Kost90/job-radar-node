// Package filter decides which postings are worth a closer look. It ports src/filter.ts.
package filter

import (
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/Kost90/job-radar-node/crawler/internal/ats"
	"github.com/Kost90/job-radar-node/crawler/internal/config"
)

const (
	day       = 24 * time.Hour
	maxAgeDay = 7
)

// Result of MatchJob. Reasons explain the decision: why it was rejected, or what matched.
type Result struct {
	Match   bool
	Score   int
	Reasons []string
}

func reject(reason string) Result { return Result{Reasons: []string{reason}} }

// MatchJob is a pure function: the same job, profile and time always give the same result.
func MatchJob(job ats.Job, p config.Profile, now time.Time) Result {
	if job.UpdatedAt.IsZero() {
		return reject("updatedAt: invalid date")
	}
	age := now.Sub(job.UpdatedAt)
	if age > maxAgeDay*day {
		return reject(fmt.Sprintf("too old: %dd", int(age/day)))
	}

	title := strings.ToLower(job.Title)
	location := strings.ToLower(job.Location)
	description := strings.ToLower(job.Description)

	if excluded := has(title, p.ExcludeTitleKeywords); len(excluded) > 0 {
		return reject("excluded: " + strings.Join(excluded, ", "))
	}
	titleHits := has(title, p.TitleKeywords)
	if len(titleHits) == 0 {
		return reject("title does not match")
	}
	if places := has(location, p.Locations); len(places) == 0 {
		loc := job.Location
		if loc == "" {
			loc = "unknown"
		}
		return reject("location: " + loc)
	}
	skills := has(description, p.SkillKeywords)
	if len(skills) == 0 {
		return reject("skills not matched")
	}

	score := min(100, 40+10*len(skills))
	minScore := math.Inf(-1)
	if p.MinScore != nil {
		minScore = *p.MinScore
	}
	return Result{
		Match:   float64(score) >= minScore,
		Score:   score,
		Reasons: []string{"title: " + strings.Join(titleHits, ", "), "skills: " + strings.Join(skills, ", ")},
	}
}

// has returns the keywords (lowercased, in profile order) that occur in text as whole words.
func has(text string, words []string) []string {
	var hits []string
	for _, w := range words {
		w = strings.ToLower(w)
		if containsWord(text, w) {
			hits = append(hits, w)
		}
	}
	return hits
}

// containsWord reports whether word occurs in text not glued to an ASCII letter or digit.
// It replaces the lookarounds (?<![a-z0-9])word(?![a-z0-9]) of the Node filter, which RE2 does not have,
// so keywords such as "node.js" and "back-end" still match.
func containsWord(text, word string) bool {
	if word == "" {
		return false
	}
	for from := 0; from <= len(text)-len(word); {
		i := strings.Index(text[from:], word)
		if i < 0 {
			return false
		}
		start := from + i
		end := start + len(word)
		if (start == 0 || !isWordByte(text[start-1])) && (end == len(text) || !isWordByte(text[end])) {
			return true
		}
		from = start + 1
	}
	return false
}

// text is lowercased, so [a-z0-9] is enough; bytes of multi-byte runes are >= 0x80 and never match
func isWordByte(b byte) bool { return (b >= 'a' && b <= 'z') || (b >= '0' && b <= '9') }

// Scored is a job that passed MatchJob.
type Scored struct {
	Job ats.Job
	Result
}

// Matches keeps the jobs that match, drops repeats of a URL (the same posting can be listed twice in one run,
// e.g. for two locations), and sorts by score, highest first; equal scores keep crawl order.
func Matches(jobs []ats.Job, p config.Profile, now time.Time) []Scored {
	seen := make(map[string]bool)
	var out []Scored
	for _, j := range jobs {
		r := MatchJob(j, p, now)
		if !r.Match || seen[j.URL] {
			continue
		}
		seen[j.URL] = true
		out = append(out, Scored{Job: j, Result: r})
	}
	sortByScore(out)
	return out
}

func sortByScore(s []Scored) {
	// insertion sort is stable and the slice holds a handful of jobs
	for i := 1; i < len(s); i++ {
		for k := i; k > 0 && s[k].Score > s[k-1].Score; k-- {
			s[k], s[k-1] = s[k-1], s[k]
		}
	}
}
