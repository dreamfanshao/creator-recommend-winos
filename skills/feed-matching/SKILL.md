---
name: feed-matching
version: 1
stages: [feed_matching]
---
# Feed card matching (web cards rendered by the system)

The supplied image is a sheet of up to four cards rendered by the application from Instagram web recommendation data: a header with "@username" and a label, the post cover inside mediaBounds, and the caption below. The rendered header is the author evidence; read it exactly as printed.

Domain guidance
- Accept only when the cover itself shows the desired subject (e.g. for consumer_technology: a phone, laptop, camera, headphones, a gadget being reviewed or unboxed, a desk setup). People talking to the camera without a visible product need a caption that names the product topic.
- Covers that are memes, quotes, sports clips, celebrities, food or travel are off-topic for a tech brief even when the caption mentions "tech" once.
- brandAccount=true for: logo-only covers, product renders on white backgrounds with prices/CTA ("Shop now", "Link in bio to buy"), media outlets (news headlines), app/store pages. Individual reviewers holding products are NOT brands.
- Giveaway/deal covers ("WIN", "50% OFF", coupon) are excludedContent for creator discovery.
- Carousel first images with large overlaid headlines: transcribe the headline as image_ocr copy.
- When the cover is a dark/blurred video frame with nothing identifiable, readable=false → unknown.
