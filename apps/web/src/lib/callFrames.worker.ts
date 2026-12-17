import { createCallTransform } from "./sframe.js";

interface TransformEvent extends Event {
  transformer: {
    options: { kind: "audio" | "video" } & (
      { key: CryptoKey; direction: "encrypt" } | { port: MessagePort; direction: "decrypt" }
    );
    readable: ReadableStream<RTCEncodedVideoFrame | RTCEncodedAudioFrame>;
    writable: WritableStream<RTCEncodedVideoFrame | RTCEncodedAudioFrame>;
  };
}

// A transform that cannot authenticate its input never forwards it.
async function attach({ options, readable, writable }: TransformEvent["transformer"]) {
  const key = options.direction === "encrypt" ? options.key : await new Promise<CryptoKey>((resolve, reject) => {
    const { port } = options;
    port.onmessageerror = reject;
    port.onmessage = ({ data }) => { port.close(); resolve(data); };
  });
  const transform = await createCallTransform(key, options.kind, options.direction);
  const pipeline = new TransformStream<RTCEncodedAudioFrame | RTCEncodedVideoFrame, RTCEncodedAudioFrame | RTCEncodedVideoFrame>({
    async transform(frame, controller) {
      if (!frame.data.byteLength) return;
      const data = await transform(frame.data);
      if (!data) return;
      frame.data = data;
      controller.enqueue(frame);
    },
  });
  await readable.pipeThrough(pipeline).pipeTo(writable);
}

self.addEventListener("rtctransform", (event) => {
  void attach((event as TransformEvent).transformer).catch(() => self.postMessage("transform-failed"));
});
