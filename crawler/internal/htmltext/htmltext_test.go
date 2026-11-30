package htmltext

import "testing"

func TestDecodeEntities(t *testing.T) {
	cases := map[string]string{
		"&lt;b&gt;":        "<b>",
		"Tom &amp; Jerry":  "Tom & Jerry",
		"&#39;quoted&#39;": "'quoted'",
		"&#x2014;":         "—",
		"&#X2014;":         "—",
		"&AMP;":            "&",
		"&unknown;":        "&unknown;",
		"&#xD800;":         "&#xD800;", // a lone surrogate is not text
		"&#99999999999;":   "&#99999999999;",
	}
	for in, want := range cases {
		if got := DecodeEntities(in); got != want {
			t.Errorf("DecodeEntities(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestToText(t *testing.T) {
	cases := map[string]string{
		"&lt;h2&gt;About&lt;/h2&gt;&lt;p&gt;We pay &amp;amp; ship&lt;/p&gt;": "About\nWe pay & ship",
		"<p>We use <strong>TypeScript</strong> &amp; AWS.</p>":               "We use TypeScript & AWS.",
		"one<br>two<br />three<BR/>four":                                     "one\ntwo\nthree\nfour",
		"<ul><li>a</li><li>b</li></ul>":                                      "a\nb",
		"  lots \t of\t\t blanks  ":                                          "lots of blanks",
		"line&#160;\n&#160;next":                                             "line\nnext", // a no-break space is whitespace in JavaScript's \s
		"":                                                                   "",
	}
	for in, want := range cases {
		if got := ToText(in); got != want {
			t.Errorf("ToText(%q) = %q, want %q", in, got, want)
		}
	}
}
