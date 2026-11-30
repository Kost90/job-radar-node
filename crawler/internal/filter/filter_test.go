package filter

import (
	"slices"
	"testing"
	"time"

	"github.com/Kost90/job-radar-node/crawler/internal/ats"
	"github.com/Kost90/job-radar-node/crawler/internal/config"
)

var now = time.Date(2026, 11, 27, 7, 0, 0, 0, time.UTC)

func minScore(v float64) *float64 { return &v }

var profile = config.Profile{
	TitleKeywords:        []string{"backend", "node"},
	ExcludeTitleKeywords: []string{"staff", "intern"},
	SkillKeywords:        []string{"typescript", "aws", "node"},
	Locations:            []string{"london", "uk"},
	MinScore:             minScore(70),
}

func job(mods ...func(*ats.Job)) ats.Job {
	j := ats.Job{
		Source: ats.Greenhouse, Company: "acme", ID: "1", Title: "Backend Engineer", Location: "London",
		URL: "https://jobs.example/1", UpdatedAt: now,
	}
	for _, m := range mods {
		m(&j)
	}
	return j
}

func with(title, location, description string) func(*ats.Job) {
	return func(j *ats.Job) { j.Title, j.Location, j.Description = title, location, description }
}

func TestMatchJob(t *testing.T) {
	cases := []struct {
		title, location, description string
		match                        bool
		score                        int
	}{
		{"Backend Engineer", "London", "", false, 0},
		{"Node.js Developer", "London", "TypeScript and AWS Node.js react", true, 70},
		{"Staff Backend Engineer", "London", "", false, 0},
		{"Frontend Engineer", "London", "", false, 0},
		{"Backend Engineer", "New York", "", false, 0},
		{"Backend Engineer", "Remote - Europe", "", false, 0},
	}
	for _, tc := range cases {
		t.Run(tc.title+" / "+tc.location, func(t *testing.T) {
			r := MatchJob(job(with(tc.title, tc.location, tc.description)), profile, now)
			if r.Match != tc.match || r.Score != tc.score {
				t.Errorf("got match=%v score=%d, want match=%v score=%d (%v)", r.Match, r.Score, tc.match, tc.score, r.Reasons)
			}
		})
	}
}

func TestReasons(t *testing.T) {
	cases := []struct {
		job  ats.Job
		want []string
	}{
		{job(with("Intern Backend", "London", "")), []string{"excluded: intern"}},
		{job(with("Frontend Engineer", "London", "")), []string{"title does not match"}},
		{job(with("Backend Engineer", "", "")), []string{"location: unknown"}},
		{job(with("Backend Engineer", "Paris", "")), []string{"location: Paris"}},
		{job(with("Backend Engineer", "London", "go")), []string{"skills not matched"}},
		{job(func(j *ats.Job) { j.UpdatedAt = time.Time{} }), []string{"updatedAt: invalid date"}},
		{job(func(j *ats.Job) { j.UpdatedAt = now.Add(-10*24*time.Hour - time.Hour) }), []string{"too old: 10d"}},
		{job(with("Backend Node Engineer", "London", "typescript, AWS")), []string{"title: backend, node", "skills: typescript, aws"}},
	}
	for _, tc := range cases {
		if got := MatchJob(tc.job, profile, now).Reasons; !slices.Equal(got, tc.want) {
			t.Errorf("%q: reasons = %q, want %q", tc.job.Title, got, tc.want)
		}
	}
}

func TestAgeBoundary(t *testing.T) {
	exactly7 := job(with("Backend", "London", "typescript aws node"), func(j *ats.Job) { j.UpdatedAt = now.Add(-7 * 24 * time.Hour) })
	if !MatchJob(exactly7, profile, now).Match {
		t.Error("7 days old is still fresh")
	}
	future := job(with("Backend", "London", "typescript aws node"), func(j *ats.Job) { j.UpdatedAt = now.Add(time.Hour) })
	if !MatchJob(future, profile, now).Match {
		t.Error("a date slightly in the future is not too old")
	}
}

func TestRespectsMinScore(t *testing.T) {
	strict := profile
	strict.MinScore = minScore(60)
	if MatchJob(job(), strict, now).Match {
		t.Error("no skills must not match")
	}
	r := MatchJob(job(with("Backend", "London", "typescript")), strict, now)
	if r.Match || r.Score != 50 {
		t.Errorf("score 50 is under 60: %+v", r)
	}
}

func TestWholeWordKeywords(t *testing.T) {
	p := profile
	p.ExcludeTitleKeywords = []string{"intern", "ios"}
	p.SkillKeywords = []string{"sql", "typescript"}
	p.MinScore = minScore(50)
	const desc = "We use TypeScript and SQL."

	for title, want := range map[string]bool{
		"Backend Engineer, Internal Tools": true,
		"Backend Engineer Intern":          false,
		"Intern, Backend Engineer":         false,
		"Backend Engineer (Intern)":        false,
		"Backend Engineer, Radios":         true,
		"Backend Engineer iOS":             false,
	} {
		if got := MatchJob(job(with(title, "London", desc)), p, now).Match; got != want {
			t.Errorf("exclude %q: match = %v, want %v", title, got, want)
		}
	}

	withDot := p
	withDot.TitleKeywords = []string{"node.js"}
	for title, want := range map[string]bool{
		"Senior Node.js Developer": true,
		"Senior Nodexjs Developer": false, // "." is literal, not "any character"
	} {
		if got := MatchJob(job(with(title, "London", desc)), withDot, now).Match; got != want {
			t.Errorf("dot keyword %q: match = %v, want %v", title, got, want)
		}
	}

	if MatchJob(job(with("Backend", "London", "We use NoSQL and Go.")), p, now).Match {
		t.Error("sql must not match inside nosql")
	}
	if MatchJob(job(with("Backend", "Milwaukee, WI", desc)), p, now).Match {
		t.Error("uk must not match inside milwaukee")
	}
}

func TestContainsWord(t *testing.T) {
	cases := []struct {
		text, word string
		want       bool
	}{
		{"node.js developer", "node.js", true},
		{"nodexjs", "node.js", false},
		{"back-end engineer", "back-end", true},
		{"full stack", "full stack", true},
		{"nosql then sql", "sql", true}, // the first hit is glued, a later one is not
		{"sql", "sql", true},
		{"mysql", "sql", false},
		{"sql2", "sql", false},
		{"(sql)", "sql", true},
		{"ésql", "sql", true}, // non-ASCII letters are not [a-z0-9], as in the JavaScript regex
		{"élsql", "sql", false},
		{"short", "longer than text", false},
		{"anything", "", false},
	}
	for _, tc := range cases {
		if got := containsWord(tc.text, tc.word); got != tc.want {
			t.Errorf("containsWord(%q, %q) = %v, want %v", tc.text, tc.word, got, tc.want)
		}
	}
}

func TestRealProfile(t *testing.T) {
	_, real, err := config.Load()
	if err != nil {
		t.Fatal(err)
	}
	const desc = "Build REST APIs in TypeScript with ReactJS and NextJS."
	for _, title := range []string{
		"Backend Engineer Internship",
		"Backend Engineer Interns",
		"Software Engineer, Data Engineering",
		"Software Engineer, QA Engineering",
	} {
		if MatchJob(job(with(title, "London", desc)), real, now).Match {
			t.Errorf("%q must be excluded", title)
		}
	}

	r := MatchJob(job(with("Backend Engineer", "London", desc)), real, now)
	if !r.Match || !slices.Contains(r.Reasons, "skills: typescript, reactjs, nextjs, rest apis") {
		t.Errorf("plural and glued skill variants: %+v", r)
	}

	r = MatchJob(job(with("Backend Engineer", "London", "TypeScript, React.js")), real, now)
	if r.Match || r.Score != 60 || !slices.Contains(r.Reasons, "skills: typescript, react") {
		t.Errorf("React.js counts as one skill: %+v", r)
	}

	// profile keywords are lowercased before matching ("Node.js Developer" in profile.json)
	if r := MatchJob(job(with("Node.js Developer", "London", desc)), real, now); !r.Match {
		t.Errorf("mixed-case profile keyword: %+v", r)
	}
}

func TestMatchesDedupsByURLAndSortsByScore(t *testing.T) {
	p := profile
	p.MinScore = minScore(50)
	jobs := []ats.Job{
		job(with("Backend", "London", "typescript"), func(j *ats.Job) { j.ID, j.URL = "low", "https://a/low" }),
		job(with("Backend", "London", "typescript aws node"), func(j *ats.Job) { j.ID, j.URL = "high", "https://a/high" }),
		job(with("Backend", "London", "typescript aws node"), func(j *ats.Job) { j.ID, j.URL = "repeat", "https://a/high" }),
		job(with("Frontend", "London", "typescript"), func(j *ats.Job) { j.ID, j.URL = "nomatch", "https://a/no" }),
		job(with("Backend", "London", "typescript"), func(j *ats.Job) { j.ID, j.URL = "low2", "https://a/low2" }),
	}
	var got []string
	for _, m := range Matches(jobs, p, now) {
		got = append(got, m.Job.ID)
	}
	if want := []string{"high", "low", "low2"}; !slices.Equal(got, want) {
		t.Errorf("ids = %v, want %v (first URL wins, highest score first, stable)", got, want)
	}
}
