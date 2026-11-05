# RAG evaluation (test split)

55 questions: 46 answerable, 9 unanswerable. Offline extractive answerer, production retrieval settings.

## Retrieval

| Method | Doc recall@1 | Doc recall@5 | Passage hit@1 | Passage hit@5 | MRR |
| --- | ---: | ---: | ---: | ---: | ---: |
| bm25 | 80.4% | 100.0% | 69.6% | 93.5% | 0.791 |
| dense | 95.7% | 100.0% | 82.6% | 100.0% | 0.899 |
| hybrid | 93.5% | 100.0% | 87.0% | 97.8% | 0.915 |
| hybrid + rerank | 93.5% | 100.0% | 84.8% | 100.0% | 0.920 |

## Answers

| Metric | Value |
| --- | ---: |
| Answer contains every key fact | 76.1% |
| Citations pointing to the right document | 96.4% |
| Answers citing a passage that contains the facts | 97.6% |
| Unanswerable questions correctly declined | 22.2% |
| Answerable questions wrongly declined | 8.7% |
| Answers passing verification (numbers + support) | 100.0% |
| Median latency (retrieval + rerank + answer + verify) | 725 ms |

## Misses (18)

- `q010` declined: A freelancer wants a personal loan. What proof of work history do they need?
- `q013` missing key fact: Can a Credit Manager approve a policy exception on a $40,000 loan, or who is needed?
- `q020` missing key fact: Which team reviews a payment that got blocked by sanctions screening?
- `q034` missing key fact: Am I allowed to tell a customer that we reported them for suspicious activity?
- `q041` missing key fact: What categories of chargeback reasons do we use internally?
- `q051` missing key fact: Is there any charge for receiving a wire into a Ledgerline account?
- `q053` declined: A customer is traveling in Europe and using their debit card. What extra charge applies?
- `q062` declined: Do contractors and interns need multi-factor authentication too?
- `q063` missing key fact: Can engineers use a copy of the production database for testing a new feature?
- `q064` declined: If an AI tool recommends approving a $60,000 personal loan, can it go through without a person signing off?
- `q072` missing key fact: What was the net interest margin in the third quarter?
- `q082` answered an unanswerable question: What is Ledgerline's current stock price?
- `q084` answered an unanswerable question: What is the maximum amount a customer can withdraw from an ATM per day?
- `q085` answered an unanswerable question: Who is Ledgerline's chief executive?
- `q086` answered an unanswerable question: What penalty APR applies to a Ledgerline credit card after a missed payment?
- `q088` answered an unanswerable question: What dividend per share did the board declare for the third quarter?
- `q089` answered an unanswerable question: What was Ledgerline's net income for full-year 2025?
- `q090` answered an unanswerable question: What is the minimum credit score required for a Ledgerline auto loan?
