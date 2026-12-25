<img src="logo.svg" alt="InferFit logo" width="64" height="64">

# InferFit

![InferFit start page on a desktop](docs/images/start-desktop.png)

Which AI models fit your computer? Choose your hardware with a few buttons, and InferFit shows which models should run well on it, what that means for you and what to try next. It does not simply pick the biggest model that loads.

For each of 16 models it answers four questions:

1. **Can it load?** Do the model file and a short conversation fit in memory?
2. **Can it run?** Does it still fit with a conversation long enough for the task?
3. **Is it usable?** Does it write fast enough, without a long wait before it starts?
4. **Is it suitable?** Does the publisher say it is meant for this kind of task?

It names a best match only if one should work well. It also explains why the largest model that loads was not chosen, works out whether an upgrade would help, and shows the source of each figure. Until you choose a computer, the page shows a labelled example.

Status: v0.1.2-beta, a prerelease for testing. The application is the one accepted in v0.1.1-beta. This release adds the download package, licence and repository notes.

Licence: MIT. See [LICENSE](LICENSE).

A result for an example computer, on a desktop:

![InferFit result for an example computer](docs/images/result-desktop.png)

On a phone:

<img src="docs/images/start-phone.png" alt="InferFit start page on a phone" width="320">

The screenshots show the v0.1.1-beta design. The design refresh changes the look, not the behaviour. The CI check produces new screenshots as a download; they replace these images when someone copies them into docs/images.

## Download

Download `inferfit-v0.1.2-beta.zip` from the [Releases page](https://github.com/syahirzulkurnain/inferfit/releases), unzip it, and follow **Run it** below in the unzipped folder. Nothing is installed, and no account or internet connection is needed to use the page once it is running.

## Run it

InferFit is a static page with no packages and no build step. It needs a local web server, because browsers block JavaScript modules opened straight from disk. With Python 3, in this folder:

```
python3 -m http.server 8000
```

Then open http://localhost:8000. Any other static web server also works.

The page loads only its own files. Your answers stay in the page and are not saved or sent.

## Test it

With [Bun](https://bun.sh):

```
bun test tests/
```

Node 22 can run the same tests with `node --test`. The tests cover memory, fit limits, speed and wait, usable limits, ranking, input checks, the reasons shown for larger models, the rules behind each insight and upgrade, and their exact wording. Case numbers match [docs/plan.md](docs/plan.md).

To check the page itself, with Node 22 and Google Chrome:

```
node tests/browser.js
```

This uses the page by keyboard at desktop, tablet and phone widths. It fails on browser errors, requests to other sites, sideways scroll and text with too little contrast. Screenshots go to `screenshots/`. A GitHub Actions workflow runs both checks on pull requests.

## How it works

- **Memory needed** is the model file, conversation memory for the task and working space.
- **Memory available** keeps some memory back for the system.
- **Speed** is scaled from a published result for the chosen device on one reference model, and shown as a range.
- **Ranking** puts comfortable speed first, then the publisher's stated purpose, then spare memory. Size comes after that, as a rough stand-in for ability.
- If there is no speed figure for a computer, InferFit says so and names no best match.
- **Insights** follow fixed rules applied to the results. **Upgrades** are the same assessment run again on the changed computer. No AI service is used.

Formulas, assumptions and worked examples are in [docs/plan.md](docs/plan.md).

| File | Purpose |
|---|---|
| `js/assess.js` | Calculation and ranking |
| `js/insights.js` | Rules for insights and upgrades |
| `js/words.js` | Sentences |
| `js/app.js` | Controls and results |
| `data/catalogue.json` | Models, devices, figures and sources |
| `tests/` | Calculation and insight tests, and the Chrome check |

## Limitations

- The models have not been run on real hardware for this project. Speeds are estimates and fall as a conversation grows.
- The speed ranges were set from published results for the gpt-oss models, plus four other models on one M5 Max. Ranges for other models, AMD cards and RAM are assumptions.
- Graphics card speeds are for desktop cards. The RTX 4060 is the exception: its speeds are from a laptop card, because no desktop result was found. Laptop cards are slower.
- Ollama may use a shorter conversation than a result assumes. The page shows the setting to change.
- Suitability is our reading of publishers' own statements. Quality is not scored.
- The catalogue is small and was checked on 2026-12-24. It does not update itself.
- Several graphics cards in one computer are not covered.
- LM Studio support is unknown for every model listed.

## Data sources

Every figure in the catalogue is marked verified, estimated or unknown. Verified and estimated figures name their source.

- Model files, sizes and cards: [Hugging Face](https://huggingface.co)
- Device speeds: llama.cpp community results for [NVIDIA](https://github.com/ggml-org/llama.cpp/discussions/15013), [AMD and laptop](https://github.com/ggml-org/llama.cpp/discussions/10879) and [Apple](https://github.com/ggml-org/llama.cpp/discussions/4167)
- Speed checks: [llama.cpp results for gpt-oss](https://github.com/ggml-org/llama.cpp/discussions/15396), and M5 Max results for [Gemma 4](https://gist.github.com/selfup/8954c1850d9103dce94e8d191f57a119) and [Ministral 3](https://gist.github.com/selfup/2702d6bbda4472ce165a1050d4d674d3)
- Model names for Ollama: [Ollama library](https://ollama.com/library)

Models belong to their publishers and have their own licences. InferFit is not affiliated with them.
