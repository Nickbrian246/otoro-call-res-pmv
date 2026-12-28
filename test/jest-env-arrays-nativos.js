/**
 * Entorno de jest para pruebas con librerías nativas (onnxruntime-node / Silero): jest corre cada prueba en otro
 * "realm" de V8 y sus Float32Array no son los mismos que devuelve el código nativo, así que onnxruntime rechaza
 * sus propios resultados ("A float32 tensor's data must be type of function Float32Array()"). Aquí la prueba usa
 * los arreglos tipados de Node. Solo en producción no hace falta: ahí hay un solo realm.
 */
const { TestEnvironment } = require('jest-environment-node');

class ArraysNativos extends TestEnvironment {
  constructor(config, context) {
    super(config, context);
    for (const name of [
      'ArrayBuffer',
      'Float32Array',
      'Float64Array',
      'Int8Array',
      'Int16Array',
      'Int32Array',
      'Uint8Array',
      'Uint16Array',
      'Uint32Array',
      'BigInt64Array',
      'BigUint64Array',
    ])
      this.global[name] = globalThis[name];
  }
}

module.exports = ArraysNativos;
