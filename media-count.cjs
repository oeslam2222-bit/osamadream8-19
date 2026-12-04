const fs=require("fs");
const idx=fs.readFileSync("src/index.css","utf8");
console.log("total chars:", idx.length);
console.log("media count:", (idx.match(/@media\(max-width:640px\)/g)||[]).length);
// show first 5 matches with line numbers
let m;
while ((m = /@media\(max-width:640px\)[^{]*\{[^}]*\}/g.exec(idx)) !== null) {
  console.log("found at pos", m.index, ":", m[0].substring(0,200));
}
