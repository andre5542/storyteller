"""Was the reading position kept? The pure part of the relay test: where a
device is, how far that is from where it should be, and the words for it.
`test_judge.py` checks it without any device."""

from __future__ import annotations

from dataclasses import dataclass, field

from relay_book import CHAPTER_TITLES, PARAGRAPHS, name_of

# How many paragraphs outside the page still count as the same place. Devices
# with different page sizes hand over the top of a page, or a share of the
# chapter, so a device can open a little beside the exact paragraph. The
# book's pages hold about 6 to 20 paragraphs, so this is less than a page.
SLACK = 4


def off_by(page: list[int], place: int) -> int:
    """How many paragraphs `page` (the paragraphs that start on it) is from
    `place`: 0 on the page, negative when the page comes too early in the
    book. The paragraph before the first may run on to the page, so it is on
    it too."""
    if place < page[0] - 1:
        return page[0] - 1 - place
    if place > page[-1]:
        return page[-1] - place
    return 0


def page_name(page: list[int]) -> str:
    """'K205 to K212 in "Paper Boats"'"""
    if not page:
        return "a page with none of the book's text"
    span = name_of(page[0]) if len(page) == 1 else f"{name_of(page[0])} to {name_of(page[-1])}"
    return f"{span} in “{CHAPTER_TITLES[page[0] // PARAGRAPHS]}”"


def place_name(place: int) -> str:
    return f"{name_of(place)} in “{CHAPTER_TITLES[place // PARAGRAPHS]}”"


def paragraphs(n: int) -> str:
    return f"{abs(n)} paragraph{'' if abs(n) == 1 else 's'}"


@dataclass
class Row:
    step: str
    device: str
    what: str  # "opens where the X3 left", ...
    ok: bool
    detail: str
    off: int | None = None


@dataclass
class Verdict:
    rows: list[Row] = field(default_factory=list)
    problems: list[str] = field(default_factory=list)

    def add(self, row: Row, problem: str = "") -> bool:
        self.rows.append(row)
        if not row.ok:
            self.problems.append(problem or f"{row.device}, {row.step}: {row.detail}")
        return row.ok

    def received(self, step: str, device: str, page: list[int], place: int, left_by: str,
                 what: str = "") -> bool:
        """Did `device` open the book where `left_by` left it?"""
        what = what or f"opens where {left_by} left"
        if not page:
            return self.add(Row(step, device, what, False, "showed no text of the book"),
                            f"The {device} showed no text of the book when it opened it in {step}, so its position "
                            f"could not be read. {left_by[:1].upper() + left_by[1:]} had left at {place_name(place)}.")
        off = off_by(page, place)
        detail = f"{left_by} left at {place_name(place)}; opened on {page_name(page)}"
        if off:
            detail += f", {paragraphs(off)} {'early' if off < 0 else 'late'}"
        side = "back" if off < 0 else "ahead"
        return self.add(Row(step, device, what, abs(off) <= SLACK, detail, off),
                        f"The {device} lost the position when it opened the book, in {step}. {left_by[:1].upper() + left_by[1:]} had left at "
                        f"{place_name(place)}, and the {device} opened on {page_name(page)}, {paragraphs(off)} {side}.")

    def sent(self, step: str, device: str, page: list[int], place: int | None, before: int | None) -> bool:
        """Did the server get the page `device` was closed on?"""
        what = "sends the page it was closed on"
        if not page:
            return self.add(Row(step, device, what, False, "showed no text of the book when closed"),
                            f"The {device} showed no text of the book before it was closed in {step}, so what it sent "
                            f"could not be checked.")
        if place is None:
            return self.add(Row(step, device, what, False, f"closed on {page_name(page)}; the server has no position"),
                            f"The {device} did not pass on its position when it closed the book, in {step}. It was on "
                            f"{page_name(page)}, and the server has no position at all.")
        off = off_by(page, place)
        detail = f"closed on {page_name(page)}; the server has {place_name(place)}"
        why = " still" if place == before else ""
        return self.add(Row(step, device, what, abs(off) <= SLACK, detail, -off),
                        f"The {device} did not pass on its position when it closed the book, in {step}. It was on "
                        f"{page_name(page)}, and the server{why} has {place_name(place)}, {paragraphs(off)} away.")

    def kept(self, step: str, device: str, heard: int, place: int | None, whom: str) -> bool:
        """Is what was listened to while `device` had the book open still the
        server's position?"""
        off = None if place is None else place - heard
        where = "no position" if place is None else place_name(place)
        return self.add(Row(step, device, "keeps what you listened to meanwhile", off is not None and abs(off) <= SLACK,
                            f"listened up to {place_name(heard)}; for {whom} the server has {where}", off),
                        f"The {device} replaced a newer position in {step}. While it had the book open, someone "
                        f"listened up to {place_name(heard)}, and for {whom} the server now has {where}.")

    def broke(self, step: str, device: str, doing: str, exc: BaseException) -> None:
        text = f"{type(exc).__name__}: {exc}"[:500]
        self.add(Row(step, device, f"gets through {doing}", False, text),
                 f"The {device} did not get through {doing}, in {step}, so its position is unknown. This can be the "
                 f"emulator rather than the sync: {text}")

    @property
    def ok(self) -> bool:
        return bool(self.rows) and not self.problems

    def markdown(self) -> str:
        lines = ["# One reading position across every device", ""]
        if self.ok:
            lines += [f"The position was kept all the way round: {len(self.rows)} of {len(self.rows)} checks passed."]
        elif not self.rows:
            lines += ["The test stopped before the first device opened the book."]
        else:
            lines += [f"**{len(self.problems)} of {len(self.rows)} checks failed.** The first one is the place to look."]
            lines += ["", *[f"{i}. {p}" for i, p in enumerate(self.problems, 1)]]
        lines += ["", "| Step | Device | Check | Result | Where |", "| --- | --- | --- | --- | --- |"]
        for r in self.rows:
            cells = [r.step, r.device, r.what, "pass" if r.ok else "**FAIL**", r.detail]
            lines.append("| " + " | ".join(c.replace("|", "/").replace("\n", " ") for c in cells) + " |")
        lines += ["", "“K305” is chapter 3, paragraph 5 of the test book; each paragraph starts with its own mark, "
                      "read off the device's screen."]
        return "\n".join(lines) + "\n"
