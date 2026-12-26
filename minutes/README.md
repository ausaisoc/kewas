# Local meeting notes

Kewas uses the [Minutes project by Praveen](https://github.com/praveenVnktsh/minutes) and its training prompts. The source revision for the prompts is 8aa22428a51ec2b22480e5fe2f00c92f75f0111b. The adapters are [Minutes notes v3](https://huggingface.co/praveenvnktsh00/minutes-notes-gemma4-e2b) and [Minutes tidy](https://huggingface.co/praveenvnktsh00/minutes-tidy-gemma4-e2b). The shared base is [ONNX Community Gemma 4 E2B IT](https://huggingface.co/onnx-community/gemma-4-E2B-it-ONNX). See MinutesCredits.txt for licences.

## Build both decoders

Run from the repository root with Python 3.13, curl, and the usual web build prerequisites. The developer fetch script pins the upstream revisions and verifies SHA-256 before use. The conversion adds quantised residual projections to the shared base and opens each decoder with ONNX Runtime. Reserve about 12 GB for model inputs and generated files.

    python3.13 -m venv minutes/build/env
    minutes/build/env/bin/python -m pip install -r minutes/requirements.txt
    minutes/build/env/bin/python minutes/minutes-models.py --onnx
    (cd minutes/build/onnx && ../env/bin/python ../../convert.py && shasum -a 256 -c ../../SHA256SUMS)
    npm run build

## Runtime

Transformers.js encodes the Gemma chat template and decodes generated tokens. ONNX Runtime Web runs the embedding and decoder graphs in separate workers with separate WebAssembly memory. This keeps each graph below the individual WASM heap limit. The default speech engines work without the Minutes pack. Setup is explicit and fetches same-origin model shards. Unload stops both workers. The local model cache is independent of your saved notes. Generating a draft can take minutes on CPU. Short recordings may go straight to a wrap-up. The current browser decoder accepts up to 3,200 prompt tokens including the transcript, context and existing notes. For longer meetings use an excerpt.

Title, location and attendees provide spelling hints. Name matching checks whole words near speech or assignment cues and skips ambiguous matches. Review corrections before applying them. The speaker list does not identify voices. Generated drafts may miss points and invent details. Verify them before sharing.
