JUnit reports that `junit.test.ts` and `judge.test.ts` read.

- `pytest.xml`, `pytest-broken.xml`: from a real run of pytest 9.0.3 on Python 3.12.10, Windows, 12-31-26: `pytest --junitxml=<file> tests/test_slug_pair.py`, and the same with a second file, `tests/test_broken_pair.py`, whose first line imports a module that is not there. The first file is kept as `test_slug_pair.py.txt`. The name of the machine and its paths were taken out, nothing else.
- `vitest.xml`: **no run made it.** Vitest was not on the machine and nothing was fetched, so it was written by hand after the form of its `junit` reporter as documented. Make it anew from a real run before anything is said to work with vitest.

There is none of `node --test`: the tests run that one for real.
