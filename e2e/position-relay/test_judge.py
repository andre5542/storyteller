"""Checks of the relay's own judgement, without devices:
python3 -m unittest discover -s e2e/position-relay -p 'test_*.py'"""

import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import relay_book as book  # noqa: E402
from judge import SLACK, Verdict, off_by  # noqa: E402


def page(chapter: int, first: int, last: int) -> list[int]:
    return [book.index_of(chapter, p) for p in range(first, last + 1)]


class Book(unittest.TestCase):
    def test_every_paragraph_is_found_from_its_text_and_its_offset(self):
        for chapter in range(1, len(book.CHAPTER_TITLES) + 1):
            starts, length = book.OFFSETS[chapter]
            self.assertEqual(len(starts), book.PARAGRAPHS)
            for p in (1, 2, 17, book.PARAGRAPHS):
                place = book.index_of(chapter, p)
                self.assertEqual(book.marks_in(book.paragraph_text(chapter, p)), [place])
                self.assertEqual(book.paragraph_at_char(chapter, starts[p - 1] + 3), place)
                self.assertEqual(book.paragraph_at_progression(chapter, (starts[p - 1] + 3) / length), place)
                self.assertEqual(book.name_of(place), book.mark(chapter, p))

    def test_epub_holds_every_chapter(self):
        with tempfile.TemporaryDirectory() as folder:
            with zipfile.ZipFile(book.make_book(Path(folder) / "relay.epub")) as z:
                self.assertEqual(z.namelist()[0], "mimetype")
                text = "".join(z.read(f"OEBPS/ch{c}.xhtml").decode() for c in range(1, 7))
        self.assertEqual(len(book.marks_in(text)), 6 * book.PARAGRAPHS)


class Judge(unittest.TestCase):
    def test_distance(self):
        self.assertEqual(off_by(page(2, 5, 9), book.index_of(2, 7)), 0)
        self.assertEqual(off_by(page(2, 5, 9), book.index_of(2, 4)), 0)  # runs on to the page
        self.assertEqual(off_by(page(2, 5, 9), book.index_of(2, 12)), -3)
        self.assertEqual(off_by(page(2, 5, 9), book.index_of(2, 1)), 3)

    def test_kept(self):
        v = Verdict()
        self.assertTrue(v.received("step 2", "X3", page(2, 5, 9), book.index_of(2, 7), "Kindle"))
        self.assertTrue(v.sent("step 2", "X3", page(3, 1, 6), book.index_of(3, 1), book.index_of(2, 7)))
        self.assertTrue(v.ok)

    def test_a_little_beside_the_page_is_kept_and_a_page_away_is_not(self):
        place = book.index_of(3, 20)
        self.assertTrue(Verdict().received("s", "X3", page(3, 10, 20 - SLACK), place, "Kindle"))
        self.assertFalse(Verdict().received("s", "X3", page(3, 10, 19 - SLACK), place, "Kindle"))

    def test_a_lost_position_names_the_device_and_the_step(self):
        v = Verdict()
        v.received("step 2", "X3", page(1, 1, 6), book.index_of(2, 7), "Kindle")
        self.assertFalse(v.ok)
        self.assertIn("X3 lost the position when it opened the book, in step 2", v.problems[0])
        self.assertIn("K207", v.problems[0])
        self.assertIn("31 paragraphs back", v.problems[0])

    def test_a_position_not_sent_names_the_device_and_the_step(self):
        v = Verdict()
        old = book.index_of(2, 7)
        v.sent("step 3", "app", page(4, 1, 6), old, old)
        self.assertIn("app did not pass on its position when it closed the book, in step 3", v.problems[0])
        self.assertIn("the server still has K207", v.problems[0])

    def test_a_newer_position_replaced_names_the_device(self):
        v = Verdict()
        heard = book.index_of(4, 14)
        self.assertTrue(v.kept("step 10", "web reader", heard, heard + 1, "the X3"))
        self.assertFalse(v.kept("step 10", "web reader", heard, book.index_of(1, 19), "the X3"))
        self.assertIn("web reader replaced a newer position in step 10", v.problems[0])
        self.assertIn("K414", v.problems[0])
        self.assertFalse(v.kept("step 10", "web reader", heard, None, "the X3"))

    def test_listening_saves_the_paragraph_it_reads(self):
        locator = book.listening_locator("K414")
        at = book.paragraph_at_progression(4, locator["locations"]["progression"])
        self.assertEqual(at, book.index_of(4, 14))
        self.assertIn('<p id="K414">K414', book.chapter_document(4))

    def test_nothing_checked_is_not_a_pass(self):
        self.assertFalse(Verdict().ok)

    def test_no_text_is_a_failure(self):
        v = Verdict()
        self.assertFalse(v.received("s", "app", [], 3, "X3"))
        self.assertFalse(v.sent("s", "app", [], 3, 3))


if __name__ == "__main__":
    unittest.main()
