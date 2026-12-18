export function inputModalities(model = {}) {
  const architecture = model.architecture && typeof model.architecture === 'object' ? model.architecture : {};
  return model.input_modalities || model.inputModalities || architecture.input_modalities || architecture.inputModalities || model.input;
}

export function modelInput(model = {}) {
  const values = inputModalities(model);
  return ['text', ...(Array.isArray(values) && values.some(value => ['image', '图片', '图像'].includes(value)) ? ['image'] : [])];
}

// Inspect the original listing before converting unknown modalities to text.
// Other catalogs can legitimately contain embeddings and media generators.
export function isChatModel(item) {
  if (/(?:^|[-_./])(?:bge|embed(?:ding)?s?|rerank(?:er)?)(?:$|[-_./])/i.test(item.id)) return false;
  const inputs = inputModalities(item);
  const outputs = item.architecture?.output_modalities ?? item.output_modalities ?? item.outputModalities;
  const text = value => /^(text|文字|文本)$/i.test(value);
  return (!Array.isArray(inputs) || !inputs.length || inputs.some(text))
    && (!Array.isArray(outputs) || outputs.some(text));
}
