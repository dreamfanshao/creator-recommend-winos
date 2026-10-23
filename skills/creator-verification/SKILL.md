---
name: creator-verification
version: 1
stages: [recommendation_filter, account_matching, effect_evaluation]
---
# Profile verification (country + topic)

Evidence items: name, bio, category, captions of recent posts, post locations, business_address, and "about" items of the form "Account based in <country>" read from Instagram's About this account.

Country rules
- "about" (Account based in) is the strongest evidence; business_address country_code is strong; a bio stating residence ("📍 Austin, TX", "LA based", "NYC") is acceptable; post locations need at least two different posts in the same country.
- Not evidence: language, emoji flags alone, time zone, travel posts, "shipping to US", the brand being American.
- When about says another country than the target, verdict is rejected for country briefs.

Topic rules
- Accept when the bio or ≥2 recent captions are about the desired theme. Category "Digital creator" alone is not topic evidence.
- Reject brand/store/media pages (category "Product/service", "Shopping & retail", "Media/news company") unless the brief asks for them.
- Accounts with almost no captions and a generic bio are unknown, not rejected.
