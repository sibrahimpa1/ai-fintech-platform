# RAG Evaluation Set

`rag_eval.jsonl` is a labeled question set for evaluating retrieval and grounded answering over the synthetic Ledgerline Financial corpus in `../data/corpus/`. Ledgerline Financial, Inc. is a fictional company; all documents and numbers are synthetic.

The set has 90 questions: 76 answerable (at least 10 per corpus document) and 14 unanswerable questions that sound plausible but are not covered by the corpus. Most questions paraphrase the source wording, about 20% are near-verbatim, and about 20% require combining two facts from the same document (for example, mapping a loan amount to an approval tier).

## Fields

| Field | Meaning |
|---|---|
| `id` | Stable question id (`q001`...) |
| `split` | `dev` or `test` |
| `question` | The question as an employee might type it |
| `answerable` | `false` if the corpus does not contain the answer |
| `doc_id` | Corpus file stem that answers the question (`null` if unanswerable) |
| `key_facts` | 1-3 short strings that must appear in a correct answer (empty if unanswerable) |
| `category` | `threshold`, `timeline`, `role`, `fee`, `metric`, `process`, or `unanswerable` |

## Key facts

Every key fact appears verbatim (case-insensitive) in the document named by `doc_id`. An answer is scored as correct when it contains all key facts (case-insensitive substring match) and cites that document. For unanswerable questions, a correct response declines to answer instead of guessing. Any edit to the corpus or this file must keep every key fact present in its document; re-run a verbatim check after changes.

## Splits

- `dev` (55 questions, 15 unanswerable): used to tune retrieval and answering settings such as top-k, similarity or refusal thresholds, and prompts. Questions `q091`-`q110` were added after the first tuning round: with only 5 unanswerable dev questions the abstain threshold overfit, so 10 answerable and 10 near-miss unanswerable questions were written for dev. The test split was not changed.
- `test` (55 questions): held out. Report metrics on `test` only, and never tune on it.

Both splits are stratified across all seven documents and both include unanswerable questions.
