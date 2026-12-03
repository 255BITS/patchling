# Show HN draft · Patchling’s editable stream overlay

**Demo to lead with.** In the signed-out overlay studio, open `config.json`, change the title from `MIKKEL GARCIA` to `NIGHT SHIFT`, and click **↻ replay**. The name on the animated lower third changes. The subtitle still reads `TECH CONFLUENCE`. Use the studio itself as the submission URL. [Try the overlay](https://255bits.github.io/patchling-examples/overlay.html) · [Seed config and animation](https://github.com/255BITS/patchling-examples/tree/ef5e4bee7550f45dbe5c6f8e579b67f0d2f4c2d7/overlay)

**Benchmark for the opening.** [G04 result pending. Insert the measured count, denominator, method and link to the frozen results here.]

**Angle for the founder comment.** Turning a name change into a demo makes a wrong edit easy to spot. With a NanoGPT sign-in or API key, try asking for “Change only the lower-third title to NIGHT SHIFT.” Open **Generated diff** to see which lines the model proposed, then check the title and subtitle in the preview. The page passes its project files to `generateDiff` and gives the diff and the original files to `smartapply`. The resulting file map drives the next preview. [Studio edit loop](https://github.com/255BITS/patchling-examples/blob/ef5e4bee7550f45dbe5c6f8e579b67f0d2f4c2d7/overlay.html#L852-L892)

**Author note.** Use these facts to write an original `Show HN` title and first comment. Add the reason you chose a stream overlay and an edit you personally tried. HN asks submitters to write their own text. [Show HN guidelines](https://news.ycombinator.com/showhn.html) · [HN submission guidelines](https://news.ycombinator.com/newsguidelines.html)
