---
name: request-parsing
version: 1
stages: [request_parsing, seed_profile_analysis]
---
# Request parsing and seed analysis

Purpose: turn an operator's one-sentence brief (often Chinese) or 2–10 reference profiles into ONE CreatorProfile.

Domain guidance
- Map product categories to themes: 数码/3C/手机/相机/耳机/电脑 → consumer_technology; AI 工具/软件/编程 → software_ai; 美妆/护肤 → beauty_skincare; 穿搭/时尚 → fashion_style; 健身/瑜伽/跑步 → fitness_sport; 美食/烘焙/探店 → food_cooking; 家居/收纳 → home_design; 母婴/育儿 → parenting_family; 宠物 → pets_animals; 汽车 → cars_mobility.
- Keywords must be English search phrases people actually post with (e.g. "phone review", "unboxing", "skincare routine"), 3–12 items, no hashtags, no brand-only words unless the brief names the brand.
- "达人/博主/KOL/网红" means individual creators: add exclusions such as "official brand accounts", "stores", "deal pages" only when the brief says so; the rules layer already removes stores.
- Country: only from explicit words (美国/US/United States/北美→ needsClarification). Language of the brief is never a country.
- Target counts: "20 个" → 20. Ranges ("20-30") → needsClarification unless one number is explicit.
- Follower ranges, engagement or price are NOT supported fields: mention them in needsClarification instead of inventing a field.
- Seeds: classify each profile from its own bio/captions only. A celebrity or brand page is "insufficient" for creator style. Two seeds from different themes must not be merged.
