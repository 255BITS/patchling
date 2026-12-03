# Show HN: Patchling edits a stream overlay from a diff

Submission URL: <https://255bits.github.io/patchling-examples/overlay.html>

Open `config.json`, change `MIKKEL GARCIA` to `NIGHT SHIFT`, and click **↻ replay**. The name on the animated lower third changes. The subtitle still reads `TECH CONFLUENCE`. You can try this part signed out. [Seed config and animation](https://github.com/255BITS/patchling-examples/tree/ef5e4bee7550f45dbe5c6f8e579b67f0d2f4c2d7/overlay)

We replayed 200 difficult patches (43 archived attempts and 157 controlled edits). At the tested revision, `smartapply` produced the exact expected files in 161 cases, returned wrong files in 12, and refused 27. It recovered 124 of the 162 patches `git apply` refused. Its fallback called a local Qwen2.5-Coder-1.5B-Instruct model on 36 of the 200. [Results and method](https://github.com/255BITS/patchling/blob/df5241814a6def932995679537a58686d6612302/benchmark/rescued/README.md)

Here’s the same edit through a model. With a NanoGPT sign-in or API key, ask the studio to “change only the lower-third title to NIGHT SHIFT” on a fresh page. Open **Generated diff**. Did the model leave the subtitle alone? You can read the proposed lines and see what actually made it onto the screen. [Studio edit loop](https://github.com/255BITS/patchling-examples/blob/ef5e4bee7550f45dbe5c6f8e579b67f0d2f4c2d7/overlay.html#L852-L892)

Patchling is the JavaScript library underneath this. The studio gives it the project as a map of filenames to text. `generateDiff` returns the model’s proposed patch. `smartapply` takes that patch and the original map, and the studio builds its next preview from the result. [Library interface](https://github.com/255BITS/patchling/blob/9e08992e1e3e24bfe1a141a7b9753a4ad1350d7b/README.md#L178-L193)

---

**For Mikkel.** This working draft is for reference. Write the HN title and first comment in your own words, including why you built the overlay or something you saw when trying an edit. HN asks submitters to write their own text. [Show HN guidelines](https://news.ycombinator.com/showhn.html) · [HN submission guidelines](https://news.ycombinator.com/newsguidelines.html)
