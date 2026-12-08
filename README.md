# Drill Log

A training recorder for a phone or tablet: timer, stopwatch, random cue caller, and big buttons generated from a one-line drill definition. Records stay on the device (IndexedDB); export as JSON, CSV or Markdown.

## Drill line

```
name | contents | variables | setup
Wall two-touch | Pass to wall, first touch through the called gate | gate:hit/miss; calls:count; sprints:count | 30s; cues=left/right; gap=2-5s
```

- Columns split by tab, pipe or comma (detected from the first line).
- Variable types: `count` · `hit/miss` · `time` · `number` · `scale 0-3` · `note`.
- Setup (optional): `30s` countdown or `stopwatch`; `cues=a/b/c`; `gap=2-5s`.
- Labels `sprints` and `strikes` count against weekly budgets (editable under Data).

## Files

`index.html` · `style.css` · `core.js` (parser, stats, exports; pure functions) · `app.js` (screens, timer, storage) · `sw.js` (offline cache; raise `VERSION` with each release).

## Test

```
node test/core.test.js
```
