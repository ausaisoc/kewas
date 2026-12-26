# Kewas software and speech model

The combined browser application is distributed under GPL-3.0-or-later. Original Kewas components retain their MIT notices. Source and build instructions are available at https://github.com/ausaisoc/kewas. The full notices are available at ./licences.txt.

## Speech

TinyASR by dkaraush, https://github.com/dkaraush/tinyasr, revision 39021c5372df3d311c9968583c60331e03ab097b. The default recogniser, its English model and the adapted web worker use GPL-3.0-or-later. Kewas adaptations dated 27 December 2026 connect the worker to local audio windows and same-origin model files.
The upstream project credits YODAS v3 by ESPnet (CC BY 3.0, https://huggingface.co/datasets/espnet/yodas3). Silero VAD is provided under MIT (https://github.com/snakers4/silero-vad).

NVIDIA Parakeet TDT 0.6B v2, https://huggingface.co/nvidia/parakeet-tdt-0.6b-v2
Licensed under Creative Commons Attribution 4.0, https://creativecommons.org/licenses/by/4.0/
The English ONNX conversion and quantisation are by ysdede, https://huggingface.co/ysdede/parakeet-tdt-0.6b-v2-onnx
This app serves the quantised files in parts and reassembles them locally. It uses parakeet.js and ONNX Runtime Web under the MIT licence.

## Audio

Mediabunny and its MP3 encoder extension are provided under MPL 2.0. MP3 export uses the LAME encoder, https://lame.sourceforge.io/, under the GNU Lesser General Public License. The local archive includes the library sources, licence texts and build instructions. You can replace the MP3 worker with a compatible build in your own copy.

Source archive at ./audio-sources.zip
ONNX Runtime notices at ./ort-notices.txt

## Optional Minutes models

Thanks to [Praveen](https://github.com/praveenVnktsh) for [Minutes](https://github.com/praveenVnktsh/minutes), the prompt format, [live notes v3](https://huggingface.co/praveenvnktsh00/minutes-notes-gemma4-e2b) and [tidy](https://huggingface.co/praveenvnktsh00/minutes-tidy-gemma4-e2b) adapters. Kewas quantises the adapter projections to INT4 and adds them to the [ONNX Community Gemma 4 E2B IT](https://huggingface.co/onnx-community/gemma-4-E2B-it-ONNX) graphs based on Google Gemma. Transformers.js by Hugging Face and ONNX Runtime Web by Microsoft run locally. See [licences](./licences.txt).
