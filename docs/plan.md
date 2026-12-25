# InferFit plan, v0.1.2-beta

InferFit shows which local AI models suit a computer and a task, and recommends the most practical one. It does not recommend the biggest model the computer can load.

Sources were checked on 2026-12-24. Model and device figures are in `data/catalogue.json`, each with a source and a status: **verified** (read from the linked source), **estimated** (calculated or judged by us) or **unknown**. Constants marked *assumption* below are our choices.

## 1. Existing tools and what is different

| Tool | What it does well | What InferFit does differently |
|---|---|---|
| [llmfit](https://github.com/AlexsJones/llmfit) | Terminal and web app. Detects hardware and scores quality, speed, fit and context. Collects measured speeds. | Nothing to install. Four plain verdicts instead of combined scores. |
| [CanIRun.ai](https://www.canirun.ai/) | Website. Detects the GPU, lists 148 models and 314 devices, grades models S to F, browses by task. | Shows which question failed and why, not one grade. |
| [FitLLM](https://fitllm.run) | Open calculator with accurate cache sizes for newer model designs. | Starts from the task and ends with a recommendation. |
| [ModelFit](https://modelfit.io/vram-calculator/) | Website. Names a best pick for each card, with estimated speed and typical error. | Counts the wait before the first word, and links each figure to its source. |
| [LM Studio](https://lmstudio.ai/docs/cli/local-models/load), [GGUF Parser](https://github.com/gpustack/gguf-parser-go) | Memory estimates for one chosen model. | Compares models before anything is downloaded. |

These tools already do memory estimates, speed estimates and task filters well. InferFit is not first at any of them. Its difference is the combination:

1. Load, run, usable and suitable are answered separately, and the first failure is explained.
2. The time to read the user's prompt counts, not only the writing speed. A computer can chat well and still be too slow for a long document.
3. The result explains why the largest model that loads was not chosen.
4. Every figure shows its status and source. Unknown speed gives no top pick.

We read these tools' public pages and did not test them in depth. Do not claim in the product that no other tool does this.

## 2. Method

Calculate in bytes. 1 GiB = 2^30 bytes. Show memory in GiB. Card and Mac memory sizes are treated as GiB.

### Inputs

- **From the user:** computer type (Apple Silicon, NVIDIA, AMD, other GPU, no GPU), device, GPU memory if "other", RAM, RAM type, task.
- **From the catalogue:** file size, cache figures, bytes read per word piece ("token"), task evidence, and each device's published speed on one reference model.

| Task | Context (tokens) | Prompt (tokens) | Longest wait | Minimum speed | Comfortable speed |
|---|---|---|---|---|---|
| `chat` | 8,192 | 500 | 10 s | 5.3 tok/s | 10.6 tok/s |
| `coding` | 16,384 | 4,000 | 30 s | 10.6 tok/s | 21.2 tok/s |
| `documents` | 32,768 | 24,000 | 120 s | 5.3 tok/s | 10.6 tok/s |
| `images` | 8,192 | unknown | not assessed | 5.3 tok/s | 10.6 tok/s |

5.3 tok/s is average silent reading pace: [238 words a minute](https://www.gwern.net/doc/psychology/linguistics/2019-brysbaert.pdf) at [0.75 words per token](https://help.openai.com/en/articles/4936856-what-are-tokens-and-how-to-count-them). Comfortable is double that. The coding speeds, contexts, prompts and waits are *assumptions*.

### Memory needed

```
need(ctx) = fileBytes
          + visionBytes                              (images task only)
          + ctx × fullBytesPerToken
          + slidingCells × slidingBytesPerToken      (0 if the model has no sliding window)
          + fixedStateBytes
          + 0.5 GiB working space                    (assumption)

slidingCells = min(ctx, slidingWindow + 512 rounded up to a multiple of 256)
```

- `fullBytesPerToken` = sum over full-attention layers of cache heads × (key length + value length) × 2 bytes. `slidingBytesPerToken` is the same for sliding-window layers.
- The 2 bytes are the 16-bit cache, the default in [Ollama](https://docs.ollama.com/faq) and [llama.cpp](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md). The sliding rule follows [llama.cpp's cache code](https://github.com/ggml-org/llama.cpp/blob/master/src/llama-kv-cache-iswa.cpp) for one conversation.
- `fixedStateBytes` covers Qwen's linear-attention layers: layers × heads × 128 × 128 × 4 bytes.

### Memory available

| Computer | GPU budget | RAM budget |
|---|---|---|
| Apple Silicon | 70% of memory, as [llama.cpp advises](https://github.com/ggml-org/llama.cpp/discussions/15396) | 0 (shared) |
| GPU | GPU memory − 1 GiB, llama.cpp's default margin | RAM − 4 GiB (*assumption*), never below 0 |
| No GPU | 0 | RAM − 4 GiB (*assumption*), never below 0 |

Fit against a budget: **yes** up to 90%, **tight** up to 100%, otherwise **no**. Try the GPU budget first, then GPU + RAM together ("split"), or RAM alone if there is no GPU. The share in RAM is `(need − GPU budget) ÷ need`.

### The four questions

1. **Can it load?** `need(4,096)` fits. 4,096 is the smallest context llama.cpp's automatic fit will choose.
2. **Can it run?** `need(task context)` fits, and the context is within `maxContext`. All 16 models' architectures are registered in llama.cpp and all have an Ollama tag. LM Studio support is unknown.
3. **Is it usable?** Speed and wait, below.
4. **Is it suitable?** The publisher's model card, quoted in the catalogue. **Strong**: the card names the task. **Partial**: indirect support. **None**: no support, or no image input for `images`. This is our reading of the publisher's claims, not a measure of quality.

### Speed

```
deviceRate   = device generateTps × reference fileBytes        (bytes per second)
ramRate      = 51.2 GB/s DDR4-3200, 89.6 GB/s DDR5-5600        (2 channels × 8 bytes × transfer rate)
seconds per token = gpuShare × readBytes ÷ (deviceRate × f)  +  ramShare × readBytes ÷ (ramRate × r)
wait         = prompt tokens ÷ (device promptTps × reference parameters ÷ activeParameters × p)
```

| Factor | Slow end | Fast end |
|---|---|---|
| `f`, ordinary model | 0.7 | 1.0 |
| `f`, mixture-of-experts model | 0.6 | 0.9 |
| `r`, ordinary model | 0.5 | 0.8 |
| `r`, mixture-of-experts model | 0.3 without a GPU, 0.5 when split | 0.72 |
| `p`, Apple M1 to M4 | 0.45 | 1.4 |
| `p`, Apple M5 | 0.2 | 1.4 |
| `p`, NVIDIA, AMD | 0.25 | 1.0 |

For split models, halve the slow end of the final speed. Show speeds as a range, and anything above 100 as "over 100". A rounded figure keeps extra decimals if rounding would move it onto or across a limit, so that a result never contradicts its own verdict. The wait is calculated only when the whole model is on the GPU. Otherwise it is unknown. It is the time to read the prompt. It leaves out loading the model and any hidden reasoning before the answer, and the page says so.

**How the factors were checked.** We compared the formula with 12 [published gpt-oss results](https://github.com/ggml-org/llama.cpp/discussions/15396). Measured writing speed was 0.66 to 0.89 of the formula. Prompt speed was 0.49 to 1.38 on Apple and 0.26 to 0.64 on NVIDIA. The M5 slow end comes from community tests of [Gemma 4](https://gist.github.com/selfup/8954c1850d9103dce94e8d191f57a119) and [Ministral 3](https://gist.github.com/selfup/2702d6bbda4472ce165a1050d4d674d3) on a 36 GB M5 Max, where prompt speed fell sharply as the prompt grew. The other factors are *assumptions*: ordinary models, AMD, RAM and split.

Usable verdict, first match wins:

1. **Not reached**: it cannot run.
2. **Unknown**: no speed figure for the hardware used.
3. **No**: the fast end is below the minimum speed, or the shortest wait is over the limit.
4. **Comfortable**: all on the GPU, slow end at or above comfortable, longest wait within the limit.
5. **Acceptable**: as above, but only the minimum speed is met.
6. **Borderline**: everything else. Split and no-GPU results cannot rank higher, because their wait is unknown.

For `images` the wait is skipped, and the result says so.

### Choosing the recommendation

Keep models that run, are comfortable, acceptable or borderline, and have strong or partial evidence. Sort by:

1. Usable: comfortable, acceptable, borderline.
2. Evidence: strong, partial.
3. Memory fit: yes, tight.
4. If comfortable, more parameters first. Otherwise, higher slow-end speed first.
5. More parameters first.

Parameter count stands in for ability only among models that are already comfortable. The page must say so. Show the first model and up to two alternatives. If the first is borderline, title it "Worth trying first", not "Best match". Then name the loadable model with the most parameters, if it differs, and say what ruled it out.

### Worked examples

Memory for `chat` (8,192 tokens), in bytes:

| Part | Qwen3.5 9B | Gemma 4 12B |
|---|---|---|
| File | 5,680,522,464 | 7,121,861,440 |
| Full-layer cache | 8,192 × 32,768 = 268,435,456 | 8,192 × 16,384 = 134,217,728 |
| Sliding cache | 0 | 1,536 × 327,680 = 503,316,480 |
| Fixed state | 50,331,648 | 0 |
| Working space | 536,870,912 | 536,870,912 |
| **Total** | **6,536,160,480 (6.09 GiB)** | **8,296,266,560 (7.73 GiB)** |

Three computers, `chat`:

| | RTX 3060 12 GB, 32 GB DDR4 | Apple M1, 16 GB | RTX 4090 24 GB, 64 GB DDR5 |
|---|---|---|---|
| Budget | 11 GiB GPU + 28 GiB RAM | 11.2 GiB | 23 GiB GPU + 60 GiB RAM |
| Recommended | Ministral 3 14B | Gemma 4 E4B | Gemma 4 26B-A4B |
| Need | 9.42 GiB, 86% | 5.30 GiB, 47% | 16.73 GiB, 73% |
| Speed | 26–37 tok/s | 13–18 tok/s | over 100 tok/s |
| Wait | 0.5–1.9 s | 2.3–7.2 s | under 1 s |
| Largest that loads | Qwen3.6 35B-A3B | Ministral 3 14B | gpt-oss 120B |
| Why not | Needs 21.33 GiB, so it splits into RAM and is borderline | 4.8–6.9 tok/s and up to a 21 s wait | Needs 59.84 GiB, so it splits into RAM and is borderline |

On the same M1, `documents` changes the answer. Gemma 4 E4B could take 111 to 345 s to read the prompt, so nothing is better than borderline.

### Insights

`js/insights.js` turns results into findings, and `js/words.js` writes the sentences. Each finding follows from one of these rules. No AI service is used.

**Level of each model**, first match wins:

| Level | Rule |
|---|---|
| Too big | It cannot run |
| Not for this task | Evidence is "none" |
| Speed unknown | Usable is unknown |
| Too slow | Usable is "no" |
| Worth a try | Usable is borderline |
| Should work well | Usable is comfortable or acceptable |

**Why a model is borderline.** Every cause that applies is stated: part or all of it uses RAM; the slow end of its speed is below the task's minimum; the wait is unknown; the longest wait is over the limit.

**What this means**

| Finding | Rule |
|---|---|
| Pace | Slow-end speed ÷ 5.3 tok/s reading pace. A 300-word answer is 400 tokens, timed at both ends of the range. The borderline causes follow, or the longest wait. If a wait is given, the text says what it leaves out |
| Memory | Budget − need for the first choice. "Tight squeeze" if the fit is tight, "a little to spare" if less than 1 GiB is left |
| Bigger models | The reason the largest loadable model lost, from the ranking rules above. A model that is acceptable but not comfortable gets its speed and the comfortable speed, not a borderline cause |
| Other tasks | The assessment run for each of the other three tasks. The title compares them with the current task: better, as good, unclear or no easier |
| What stands in the way | If nothing is usable: how many models are too big, too slow or not for this task |
| RAM type | If the speed is unknown only because the RAM type is missing: the assessment run with DDR4 and with DDR5 |
| Fits on the card | If the card's speed is unknown: how many models fit entirely on it. Left out if none do |

**Would an upgrade help?** The whole assessment is run again with one part changed, and the counts, the first choice and its speed are compared. The verdict names what was compared. It does not say whether to buy.

- RAM: the next of 8, 16, 32, 64 and 128 GB. For a Mac this means choosing another Mac.
- Graphics card: the smallest listed memory that adds at least 4 GB, then the slowest such card, so that the step is modest. An AMD owner gets an AMD card, everyone else an NVIDIA card.
- No upgrade is shown if the speed is unknown, because there is nothing to compare.
- First match wins: more or fewer models that should work well, "Cannot say" if more models would fit at unknown speed, more that are worth a try, a different first choice, no extra models.
- Speed: the current first choice is assessed on both computers. If the slow end changes by a quarter or more upwards, or a fifth or more downwards, the text gives both speeds. If it is still the first choice, the verdict also says "faster" or "slower". These two limits are *assumptions*.

**Next steps.** The lighter model offered is the best-ranked one that is both faster and smaller than the first choice. If the speed is unknown, the first test is the smallest model that fits, then the next size up. The page says that this is not a ranking.

## 3. The page

### Layout and flow

One page with no steps to complete. Controls are on the left and results on the right, or below on narrow screens.

- **On arrival** the page shows a full result for an Apple M4 with 16 GB, labelled "Example only" and "not your computer". The label comes before every result, including those on the task buttons. No computer is selected, and no commands are given for the example. The only preselected answer is the task, everyday chat.
- **Your computer.** Choose the kind, then the card or chip, then memory, all with buttons. Memory can also be typed. A help section says where to find each value on Windows, macOS and Linux. Results wait until the card or chip and the memory are known. No automatic detection: browsers [round the memory figure](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/deviceMemory) and may hide the GPU. A wrong guess would be worse than a question.
- **Task.** Four buttons: everyday chat, coding help, long documents, images. Each shows its own result for this computer.
- **Results**, in this order:
  - Overview: how many models should work well, are worth a try, or do not fit.
  - Best match, only if a model is comfortable or acceptable. It shows memory used, writing speed against reading pace, speed range, wait, download size and licence. A button plays sample text at the slow end of the speed.
  - Up to two alternatives. If the speed is unknown, up to three models that fit, smallest first, and no best match.
  - What this means, and whether an upgrade would help.
  - Next steps: install Ollama, the start command, then `/set parameter num_ctx` with the task's context. Ollama's [default](https://docs.ollama.com/context-length) can be as low as 4k.
  - All 16 models as bars against the memory available. Each opens to show the four questions, the calculation, statuses and sources.

If the model can write hidden reasoning (`thinking` is `on`, `optional` or `off`), say that answers can take longer than the figures suggest, because Ollama turns it on for models that support it. Give the option that turns it off, `--think=false`. The gpt-oss models can only shorten it, with `--think=low`. Results update when an input changes. A Method section explains the formulas and limits.

### Design

The subject is fitting, so the page looks like the reference sheet for a gauge: a white page, large plain headings, square corners and hard measuring lines. Ink is for the interface and marks a chosen button. Blue is for measurement and the best match. Green, amber and red appear only as verdicts. The logo is an F drawn as a gap gauge, with a block inside the opening. Fonts are the ones already on the visitor's device. Bars grow once when results change, and stay still if the visitor asks for reduced motion.

It must work at 360 px width and by keyboard, with visible focus, labelled fields and readable contrast. Verdicts use words and symbols as well as colour.

### Architecture

Plain HTML, CSS and JavaScript modules. No framework, build step, package, web font, analytics or outside request.

```
index.html
css/style.css
js/assess.js      calculation and ranking only, no page access
js/insights.js    rules for findings and upgrades
js/words.js       sentences
js/app.js         controls and results
data/catalogue.json
tests/assess.test.js
tests/insights.test.js
tests/browser.js            page check in real Chrome
.github/workflows/check.yml runs both on pull requests
```

- Use relative paths, so that it can later be served from a subfolder. It needs a web server, because browsers block modules opened from disk.
- Add a content security policy that allows only the site itself. Insert catalogue text as text, never as HTML.
- Inputs stay in the page. Nothing is stored or sent.
- Run tests with the test runner built into Node or Bun.

### Left out

Automatic detection, multiple GPUs, Intel GPUs by name, Intel Macs with a GPU, other compression levels, adjustable context, speech and image generation, user accounts, saved results, live catalogue updates, and quality scores. The last is left out because publishers' benchmarks are not comparable with each other.

## 4. Known limitations

- Nothing was run on real hardware. Speeds are scaled from community results for one older model, Llama 2 7B.
- Speeds are for a short conversation. They fall as the conversation grows.
- The desktop RTX 4060 uses laptop RTX 4060 speeds, marked estimated.
- Graphics card speeds are for desktop cards. Laptop cards with the same name are slower and may have less memory, so the page asks laptop owners to choose "Not listed".
- Apple figures use the lowest GPU core count listed for each chip. For the M5 Max that is the 40-core version, so the 32-core version is slower than shown. Some are from old llama.cpp builds, so newer ones may be faster.
- Memory assumes one conversation, llama.cpp and the listed file. Ollama's file may differ in size. llama.cpp's saved context checkpoints can use extra RAM.
- Speed from RAM assumes two memory channels. One memory stick gives about half.
- Split mixture-of-experts models may run better than shown.
- Larger batch settings in llama.cpp need more than 0.5 GiB of working space.
- The 4 GiB kept for the system is a guess. Other open programs change it.
- Granite's card says 512K context, but its files say 131,072. We use the lower figure.
- Release dates are the creation dates of the publishers' repositories.
- 16 models is a small selection. A better one may exist. New models need a new catalogue.

## 5. Test cases

`need()` in exact bytes:

| # | Model, context, task | Expected |
|---|---|---|
| 1 | `qwen3.5-9b`, 8,192, chat | 6,536,160,480 |
| 2 | `gemma-4-12b`, 8,192, chat | 8,296,266,560 |
| 3 | `gpt-oss-20b`, 8,192, chat | 12,866,638,496 |
| 4 | `qwen3-coder-30b-a3b`, 16,384, coding | 20,704,173,216 |
| 5 | `qwen3.5-9b`, 8,192, images | 7,454,326,560 (case 1 + 918,166,080) |

Recommendations, in order, with the usable verdict. DDR4 is DDR4-3200 and DDR5 is DDR5-5600.

| # | Computer | Task | First three | Largest that loads |
|---|---|---|---|---|
| 6 | RTX 3060 12 GB, 32 GB DDR4 | chat | `ministral-3-14b`, `gemma-4-12b`, `gemma-4-e4b`, all comfortable | `qwen3.6-35b-a3b`, borderline |
| 7 | Same | coding | `gemma-4-12b`, `qwen3.5-9b`, `granite-4.2-8b`, all comfortable | `qwen3.6-35b-a3b`, borderline |
| 8 | M1, 16 GB | chat | `gemma-4-e4b`, `gemma-4-e2b`, `ministral-3-3b`, all comfortable | `ministral-3-14b`, borderline |
| 9 | Same | documents | `gemma-4-e2b`, `granite-4.2-3b`, `gemma-4-e4b`, all borderline | `ministral-3-14b`, loads but cannot run |
| 10 | RTX 4090 24 GB, 64 GB DDR5 | chat | `gemma-4-26b-a4b`, `ministral-3-14b`, `gemma-4-12b`, all comfortable | `gpt-oss-120b`, borderline |
| 11 | Same | coding | `qwen3-coder-30b-a3b`, `qwen3.8-27b`, `gemma-4-26b-a4b`, all comfortable | `gpt-oss-120b`, borderline |
| 12 | RTX 4060 8 GB, 16 GB DDR5 | chat | `gemma-4-e4b`, `gemma-4-e2b`, `ministral-3-3b`, all comfortable | `qwen3-coder-30b-a3b`, borderline |
| 13 | No GPU, 16 GB DDR4 | chat | `gemma-4-e2b`, `ministral-3-3b`, `gemma-4-e4b`, all borderline | `gpt-oss-20b`, borderline |
| 14 | No GPU, 4 GB DDR4 | any | None. The page says memory is too small. | None |
| 15 | Other GPU 12 GB, 16 GB RAM, RAM type unknown | any | No top pick. Usable is unknown for every model that runs. | `qwen3.6-35b-a3b`, unknown |

Rules and page:

| # | Check | Expected |
|---|---|---|
| 16 | `images` task | `qwen3-coder-30b-a3b`, both gpt-oss and both Granite models are "none" and never recommended |
| 17 | Need at exactly 90% and exactly 100% of the budget, and 1 byte over each | yes, tight, then tight, no |
| 18 | M1 16 GB, `ministral-3-14b`, documents | Loads: yes (GPU). Runs: no |
| 19 | Zero, negative, empty or non-numeric memory | A clear message, no result, no error in the console |
| 20 | Every catalogue figure | Has a status. Verified and estimated figures have a source that resolves to a link |
| 21 | Network panel while using the page | Requests only to the site itself |
| 22 | 360 px width, and keyboard only | No sideways page scroll. Every step can be completed |
| 23 | Case 13 result title | "Worth trying first", not "Best match" |
| 24 | A type is chosen, but no card or chip | A request to choose one, and no result |
| 25 | The page opens | A result labelled as an example, no computer selected, no commands |
| 26 | Every listed device, with several memory sizes and every task | Each borderline result states a cause. Every sentence is complete |
| 27 | Upgrades | Same counts and first choice as assessing the changed computer directly |
| 28 | Card "Not listed", 12 GB, 16 GB RAM | "Speed unknown", models smallest first, no best match, no upgrades |
| 29 | Text on the page | Contrast of at least 4.5 to 1 |
| 30 | Reduced motion is set | Nothing moves, and the pace button is hidden |
| 31 | M4, 16 GB, images | The largest model is explained by its speed, not as borderline |
| 32 | RTX 5070, 32 GB RAM, chat, RAM type unknown | RTX 5060 Ti: "More models, slower", with both speeds. 64 GB of RAM: "Cannot say" |
| 33 | The example, at every width | The label comes before the first result |

The expected values come from a separate throwaway calculation of this method. The byte totals in cases 1 and 2 were also worked by hand above. If a build disagrees, check the formulas here first.
