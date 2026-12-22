//! Damaged replies are ordinary input. They must return a result, not panic.
use patchling::model::extract_diff;
use patchling::{apply_anchored, apply_diff, plan_anchored, smartapply, Files};
use serde_json::Value;

// Xorshift with a fixed seed, so a failure repeats.
struct Random(u64);

impl Random {
    fn below(&mut self, limit: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % limit.max(1) as u64) as usize
    }
}

const PIECES: &[&str] = &[
    "",
    "\n",
    "\r",
    "\r\n",
    " ",
    "+",
    "-",
    "\\",
    "\"",
    "`",
    "@@",
    "@@\n",
    "é",
    "\u{2028}",
    "🚲",
    "\u{feff}",
    "0",
    "99999999999999999999",
    "/",
    "..",
    "\t",
    "--- ",
    "+++ ",
    "/dev/null",
    "diff --git ",
    "```",
    "```diff\n",
    "*** Begin Patch\n",
    "*** End of File\n",
    "*** End Patch\n",
    "<<<<<<< SEARCH\n",
    "=======\n",
    ">>>>>>> REPLACE\n",
    "@@ -0,0 +1 @@\n",
    "@@ -1 +1 @@\n",
    "-- \n2.53.0\n",
    "\\ No newline at end of file\n",
    "index 1..2\n",
];

fn mutate(text: &str, other: &str, random: &mut Random) -> String {
    if random.below(2) == 0 {
        // Delete, repeat, swap or borrow a whole line.
        let mut lines: Vec<&str> = text.split_inclusive('\n').collect();
        let donor: Vec<&str> = other.split_inclusive('\n').collect();
        let (i, j) = (random.below(lines.len()), random.below(lines.len()));
        match random.below(4) {
            _ if lines.is_empty() || donor.is_empty() => {}
            0 => drop(lines.remove(i)),
            1 => lines.insert(j, lines[i]),
            2 => lines.swap(i, j),
            _ => lines.insert(i, donor[random.below(donor.len())]),
        }
        return lines.concat();
    }
    let mut chars: Vec<char> = text.chars().collect();
    let start = random.below(chars.len() + 1);
    let end = (start + random.below(4)).min(chars.len());
    chars.splice(start..end, PIECES[random.below(PIECES.len())].chars());
    if random.below(20) == 0 {
        chars.truncate(random.below(chars.len()));
    }
    chars.into_iter().collect()
}

#[test]
fn mutated_replies_never_panic() {
    let text = include_str!("../../test/fixtures/executor-contract.json");
    let fixture: Value = serde_json::from_str(text).unwrap();
    let cases: Vec<(Files, &str)> = fixture["cases"]
        .as_array()
        .unwrap()
        .iter()
        .map(|case| {
            let files = serde_json::from_value(case["original"].clone()).unwrap();
            (files, case["diff"].as_str().unwrap())
        })
        .collect();
    let mut random = Random(0x5eed_1234_abcd_ef01);
    for _ in 0..20_000 {
        let (files, diff) = &cases[random.below(cases.len())];
        let (_, other) = &cases[random.below(cases.len())];
        let mut files = files.clone();
        let mut diff = (*diff).to_owned();
        for _ in 0..=random.below(4) {
            diff = mutate(&diff, other, &mut random);
        }
        if random.below(3) == 0 {
            for text in files.values_mut() {
                *text = mutate(text, other, &mut random);
            }
        }
        let _ = (apply_diff(&diff, &files), smartapply(&diff, &files));
        let _ = extract_diff(&diff);
        match (apply_anchored(&diff, &files), plan_anchored(&diff, &files)) {
            (Ok(applied), plan) => assert_eq!(Ok(applied), plan.map(|p| p.files), "{diff:?}"),
            (Err(_), Ok(plan)) => assert!(!plan.pending.is_empty(), "{diff:?}"),
            (Err(_), Err(_)) => {}
        }
    }
}
