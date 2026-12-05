# iPhone clips: CodeBlock and ChatReasoning collapse

These clips show how CodeBlock and ChatReasoning collapse and expand in Mobile Safari, on an iPhone 11 Simulator with iOS 26.2. Each story is shown at main and at the head of its pull request.

- **CodeBlock:** pull request #14426 at 466ee32c2359ae0d11586747145a84b8ba5ac9a3. Stories "Collapsible in text" (`codeblock-in-text`) and "Collapsible long block" (`codeblock-long`).
- **ChatReasoning:** pull request #14428 at f0ed18e657c956ddfb68022c78e121973340e982. Story "In message" (`chatreasoning-in-message`).
- **Main:** ff441a55e7d9ff2b70603ee1a493766064a075c1. The two CodeBlock stories exist only in #14426, so main's build adds that pull request's `CodeBlock.stories.tsx`. That file adds lines only.

## Takes

- A take opens the story, waits 6.5 s, taps the toggle, waits 1.8 s, taps it again and waits 1.8 s.
- CodeBlock starts open, so the first tap collapses it. ChatReasoning starts closed, so the first tap expands it.
- Each story has one take with Reduce Motion off and one with Reduce Motion on, at main and at the pull request head.
- The frames show the page only. The status bar and the browser's address bar are cropped out.

## Files

- `webm/` and `mp4/`: each take as VP9 WebM and as H.264 MP4. Each file holds every recorded frame at its recorded time.
- `gif/`: each take as an animated GIF at half size and 25 frames per second, for inline display. A GIF does not keep every frame.
- `stills/`: for each story, build and setting, a still before the first tap, after the first tap and after the second tap. The stills come from a second take with the same steps.
- Names are `<story>_<build>_<rm-off|rm-on>`. The build is `main`, `pr14426` or `pr14428`.
- A first pass of "Collapsible long block" is not here. Its taps missed the toggle, so nothing changed in its four clips. The `codeblock-long` clips come from a second pass in the same session.

Drafted with an AI coding agent; the tests were run as described.
