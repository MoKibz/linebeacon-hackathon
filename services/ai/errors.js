class AIError extends Error {
  constructor(code, options = {}) {
    super(code);
    this.code = code;
    Object.assign(this, options);
  }
}

module.exports = { AIError };
