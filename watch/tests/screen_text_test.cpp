#include "screen_text.h"

#include "check.h"

int main() {
  CHECK(screenText("“Hi” — it’s 20° 😀…") == "\"Hi\" - it's 20° ...");
  CHECK(screenText("Plain text.\nSecond line") == "Plain text.\nSecond line");
  CHECK(screenText("Café, Zürich, señor") == "Cafe, Zurich, senor");
  CHECK(screenText("• one\u00a0two") == "• one two");
  CHECK(screenText("well 👍🏽 done") == "well done");
  CHECK(screenText("👍") == "");
  CHECK(screenText("Straße, œuvre, Ærø") == "Strasse, oeuvre, AEro");
  // Broken UTF-8 is dropped, and never read past the end.
  CHECK(screenText("a\xFF" "b\xE2\x80") == "ab");
  return failures ? 1 : 0;
}
