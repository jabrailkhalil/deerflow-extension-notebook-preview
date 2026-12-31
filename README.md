# 代码还在，图去哪了？

[Jabrail (Dzhabrail) Khalilov](https://github.com/jabrailkhalil) · [DeerFlow 原文](https://github.com/bytedance/deer-flow/blob/0bed5c23514b10f200db36fd8fc5b15b9f51a842/frontend/src/content/zh/posts/opening-jupyter-notebooks-without-a-kernel.mdx)

我把同一个笔记本保存了两份。打开 `loss.ipynb`，第 4 轮的验证损失最低。换成 `cleared.ipynb`，代码里还有 `plt.show()`，图却不见了。预览器只展示文件里保存的内容，打开时不会运行代码。

![第 4 轮的验证损失为 0.31。清空输出后，同一段代码下方不再显示图表。](Notebook-Preview.gif)

[下载视频](https://github.com/jabrailkhalil/deerflow-extension-notebook-preview/raw/refs/heads/demo/juejin-notebook/Notebook-Preview.mp4) · [下载离线演示](https://github.com/jabrailkhalil/deerflow-extension-notebook-preview/raw/refs/heads/demo/juejin-notebook/Notebook-Preview.zip)

解压后用 Chrome 或 Edge 打开 `Notebook-Preview.html`。点击两个文件名切换预览，或用左右方向键翻页。点击右上角的 EN 可切换到英文。

## About this demo

I packaged the [Notebook Preview 0.1.0 viewer and parser](https://github.com/deer-flow/deerflow-extension-notebook-preview/tree/99b03eb9f17ea2d716b7e90607855fd333c87614) with the [two files from my article](https://github.com/bytedance/deer-flow/tree/0bed5c23514b10f200db36fd8fc5b15b9f51a842/frontend/public/examples/notebook-preview). I adapted module loading for offline use. The captions, tabs and highlights are part of this walkthrough. The plot comes from the saved PNG in cell 2.

Run `python build.py` to rebuild the HTML. With Chrome installed, run `npm install --ignore-scripts --no-save playwright-core@1.56.1` and `node test.cjs` to check the two files offline.
