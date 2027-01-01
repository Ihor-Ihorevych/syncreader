`foliate-js/` is https://github.com/johnfactotum/foliate-js at 78914aef4466eb960965702401634c2cb348e9b1 (MIT), with these changes:

- `pdf.js` is a stub and `vendor/pdfjs`, `reader.*`, `ui/` and other unused files are left out.
- `paginator.js`: the `userActed` field. Without it, the first scroll after opening a book could be ignored and the place not saved.
- `paginator.js`: a tap no longer counts as a swipe. Together with turning the page on tap, it skipped a chapter.
- `paginator.js`: after a jump to a share of a chapter, the text shown stays put when fonts load or the layout changes.
- `paginator.js`: on a touch screen, stretching a selection no longer drags the page along.
- `paginator.js`: nothing is laid out while a chapter is still loading, which failed when the window or the settings changed at that moment.

Saved places point into the pages this library builds. Before updating it, check that old places still open correctly.
