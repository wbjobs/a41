function parseEquation(equation) {
  const parts = equation.split('=');
  const leftSide = parts[0].trim();
  const rightSide = parts[1].trim();
  const addends = leftSide.split('+').map(s => s.trim());
  return { addends, sum: rightSide };
}

function getLetters(addends, sum) {
  const letters = new Set();
  for (const word of [...addends, sum]) {
    for (const ch of word) {
      letters.add(ch);
    }
  }
  return Array.from(letters);
}

function getFirstLetters(addends, sum) {
  const firsts = new Set();
  for (const word of [...addends, sum]) {
    if (word.length > 0) firsts.add(word[0]);
  }
  return firsts;
}

function wordToNumber(word, mapping) {
  let num = 0;
  for (const ch of word) {
    num = num * 10 + mapping[ch];
  }
  return num;
}

module.exports = { parseEquation, getLetters, getFirstLetters, wordToNumber };
