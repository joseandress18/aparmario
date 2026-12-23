"use strict";
// Calcula qué parte de la foto es prenda. Va aparte para que la web no se congele.
// Todo ocurre en este dispositivo: la foto no se envía a ningún sitio.
importScripts("vendor/fondo/ort.wasm.min.js");
ort.env.wasm.wasmPaths = new URL("vendor/fondo/", self.location.href).href;
ort.env.wasm.numThreads = 1;
let sesion;
self.onmessage = async ({ data: { id, pixeles, lado } }) => {
  try {
    sesion ??= ort.InferenceSession.create(new URL("vendor/fondo/u2netp.onnx", self.location.href).href, { executionProviders: ["wasm"] });
    const s = await sesion, total = lado * lado, entrada = new Float32Array(3 * total);
    const media = [0.485, 0.456, 0.406], desviacion = [0.229, 0.224, 0.225];
    let maximo = 1;
    for (let i = 0; i < pixeles.length; i++) if (i % 4 < 3 && pixeles[i] > maximo) maximo = pixeles[i];
    for (let p = 0; p < total; p++) for (let c = 0; c < 3; c++) entrada[c * total + p] = (pixeles[p * 4 + c] / maximo - media[c]) / desviacion[c];
    const salida = (await s.run({ [s.inputNames[0]]: new ort.Tensor("float32", entrada, [1, 3, lado, lado]) }))[s.outputNames[0]].data;
    self.postMessage({ id, mascara: Float32Array.from(salida) });
  } catch (e) {
    sesion = undefined;
    self.postMessage({ id, error: String(e?.message || e) });
  }
};
