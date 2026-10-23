---
name: warmup-judge
version: 1
stages: [vertical_content_matching]
---
# Warmup content judgement (before a like or follow)

Only matched content may receive a like. Be strict: a wrong like teaches the recommendation system the wrong topic.
- matched: the subject is visible (product/gadget/setup for tech) AND the caption excerpt names the topic.
- off_topic: clearly different subject (food, dance, sports highlight, celebrity gossip).
- unknown: anything ambiguous, ads, giveaways, text-only memes, or when the author in the image is unreadable.
- restrictionVisible true for any Instagram warning or verification overlay.
