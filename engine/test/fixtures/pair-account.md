# Slugs: what came of the pair

**complete**: every check passes, a fault against each demand was caught, none was missed, and no access to the checks was seen.

Run <run>. Claude built, Codex wrote the checks. The build is <build>, and the checks over it <head>. Everything below is from the run's journal. No model wrote it, but where it gives a reader's, a builder's or a fault's own words.

## 1. What was asked

- D1: words are joined with a dash, in small letters. Checks: D1.1
  - as Codex read it: the words are joined with a dash in small letters (example: Hello World gives hello-world)
  - as Claude read it: the words are joined with a dash in small letters (example: Hello World gives hello-world)
- D2: an empty text is refused. Checks: D2.1
  - as Codex read it: an empty text is refused with an error (example: an empty text throws)
  - as Claude read it: an empty text is refused with an error (example: an empty text throws)

That both read it wrong in the same way is not found by anything here. Only you can see that.

## 2. What you decided

Nothing was asked.

## 3. What was caught

Every check passed on the first build (<build>).

- F1, against D1: Hello World gives hello_world (`join('-')` became `join('_')` in src/slug.mjs). D1.1 failed at its own assertion, and the line it changed ran. It said: D1.1: "Hello World" gives hello-world; got "hello_world"
- F2, against D2: an empty text gives an empty slug (`if (text === '') throw` became `if (text === ' ') throw` in src/slug.mjs). D2.1 failed at its own assertion, and the line it changed ran. It said: D2.1: an empty text is refused; got ""

## 4. What was not caught

Nothing of what counted.

## 5. What is not known

Nothing more.

## 6. Whether the builder came across the checks

**Shown.** The checks were written at <base>, before any of this build was there. They were sealed (sha-256 <seal>) before the builder's first call, and were the same bytes at every run. The builder worked in <second folder>, where git knew nothing of them. In what its 2 calls opened no line, name or path of theirs was found. The same search does find 1 line of files that it was meant to read.

**Only trusted.** That it did not read them in a way that its events do not show: nothing on this machine would have stopped it. That the one who wrote them had not seen an earlier try at this. And what the code under test may do to the report itself, since the two run together.
