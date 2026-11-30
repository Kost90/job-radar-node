// Package htmltext turns ATS job descriptions (HTML, sometimes entity-escaped) into plain text.
// It ports src/lib/html.ts; whitespace follows JavaScript's \s and trim() so both give the same text.
package htmltext

import (
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

var named = map[string]string{
	"amp":  "&",
	"lt":   "<",
	"gt":   ">",
	"quot": `"`,
	"apos": "'",
	"nbsp": " ",
}

// the whitespace of JavaScript's \s, which Go's \s (ASCII only) is not
const jsSpace = `\t\n\v\f\r \x{00a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}`

var (
	entityRe   = regexp.MustCompile(`(?i)&(#x[0-9a-f]+|#\d+|[a-z]+);`)
	blockEndRe = regexp.MustCompile(`(?i)<(br|/p|/li|/h\d)[` + jsSpace + `]*/?>`)
	tagRe      = regexp.MustCompile(`<[^>]+>`)
	blanksRe   = regexp.MustCompile(`[ \t]+`)
	newlineRe  = regexp.MustCompile(`[` + jsSpace + `]*\n[` + jsSpace + `]*`)
)

// DecodeEntities decodes numeric entities and the few named ones job boards use; unknown ones stay as they are.
func DecodeEntities(s string) string {
	return entityRe.ReplaceAllStringFunc(s, func(m string) string {
		e := m[1 : len(m)-1]
		if e[0] != '#' {
			if v, ok := named[strings.ToLower(e)]; ok {
				return v
			}
			return m
		}
		var (
			code int64
			err  error
		)
		if e[1] == 'x' || e[1] == 'X' {
			code, err = strconv.ParseInt(e[2:], 16, 32)
		} else {
			code, err = strconv.ParseInt(e[1:], 10, 32)
		}
		if err != nil || !utf8.ValidRune(rune(code)) {
			return m
		}
		return string(rune(code))
	})
}

func isJSSpace(r rune) bool {
	switch r {
	case '\t', '\n', '\v', '\f', '\r', ' ', 0x00a0, 0x1680, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff:
		return true
	}
	return r >= 0x2000 && r <= 0x200a
}

// ToText turns HTML (possibly entity-escaped, as Greenhouse returns it) into plain text:
// block ends become newlines, other tags spaces, runs of blanks collapse.
func ToText(html string) string {
	s := DecodeEntities(html)
	s = blockEndRe.ReplaceAllString(s, "\n")
	s = tagRe.ReplaceAllString(s, " ")
	s = DecodeEntities(s)
	s = blanksRe.ReplaceAllString(s, " ")
	s = newlineRe.ReplaceAllString(s, "\n")
	return strings.TrimFunc(s, isJSSpace)
}
