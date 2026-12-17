// Highlighting for the text types canOpen opens (src/Media.cs), not the hundred of @codemirror/language-data.
// Each language is its own chunk, fetched when a file of that type is edited. The packages come with @codemirror/language-data.
import { LanguageDescription, LanguageSupport, StreamLanguage } from '@codemirror/language';

const legacy = parser => new LanguageSupport(StreamLanguage.define(parser));
const of = (name, extensions, load, filename) => LanguageDescription.of({ name, extensions, filename, load });

export const languages = [
  of('C++', ['c', 'h', 'cc', 'cpp', 'hpp', 'glsl', 'vert', 'frag', 'hlsl', 'shader'], () => import('@codemirror/lang-cpp').then(m => m.cpp())),
  of('CSS', ['css'], () => import('@codemirror/lang-css').then(m => m.css())),
  of('SCSS', ['scss'], () => import('@codemirror/lang-sass').then(m => m.sass())),
  of('LESS', ['less'], () => import('@codemirror/lang-less').then(m => m.less())),
  of('Go', ['go'], () => import('@codemirror/lang-go').then(m => m.go())),
  of('HTML', ['html', 'htm', 'svelte'], () => import('@codemirror/lang-html').then(m => m.html())),
  of('Vue', ['vue'], () => import('@codemirror/lang-vue').then(m => m.vue())),
  of('Java', ['java'], () => import('@codemirror/lang-java').then(m => m.java())),
  of('JavaScript', ['js', 'mjs', 'cjs'], () => import('@codemirror/lang-javascript').then(m => m.javascript())),
  of('JSX', ['jsx'], () => import('@codemirror/lang-javascript').then(m => m.javascript({ jsx: true }))),
  of('TypeScript', ['ts'], () => import('@codemirror/lang-javascript').then(m => m.javascript({ typescript: true }))),
  of('TSX', ['tsx'], () => import('@codemirror/lang-javascript').then(m => m.javascript({ jsx: true, typescript: true }))),
  of('JSON', ['json', 'jsonl', 'json5'], () => import('@codemirror/lang-json').then(m => m.json())),
  of('Markdown', ['md', 'markdown'], () => import('@codemirror/lang-markdown').then(m => m.markdown())),
  of('PHP', ['php'], () => import('@codemirror/lang-php').then(m => m.php())),
  of('Python', ['py'], () => import('@codemirror/lang-python').then(m => m.python())),
  of('Rust', ['rs', 'wgsl'], () => import('@codemirror/lang-rust').then(m => m.rust())),
  of('SQL', ['sql'], () => import('@codemirror/lang-sql').then(m => m.sql())),
  of('XML', ['xml', 'csproj'], () => import('@codemirror/lang-xml').then(m => m.xml())),
  of('YAML', ['yml', 'yaml'], () => import('@codemirror/lang-yaml').then(m => m.yaml())),
  of('C#', ['cs'], () => import('@codemirror/legacy-modes/mode/clike').then(m => legacy(m.csharp))),
  of('Kotlin', ['kt', 'kts'], () => import('@codemirror/legacy-modes/mode/clike').then(m => legacy(m.kotlin))),
  of('Objective-C', ['m'], () => import('@codemirror/legacy-modes/mode/clike').then(m => legacy(m.objectiveC))),
  of('Groovy', ['gradle'], () => import('@codemirror/legacy-modes/mode/groovy').then(m => legacy(m.groovy))),
  of('CMake', ['cmake'], () => import('@codemirror/legacy-modes/mode/cmake').then(m => legacy(m.cmake)), /^CMakeLists\.txt$/),
  of('diff', ['diff', 'patch'], () => import('@codemirror/legacy-modes/mode/diff').then(m => legacy(m.diff))),
  of('Dockerfile', [], () => import('@codemirror/legacy-modes/mode/dockerfile').then(m => legacy(m.dockerFile)), /^Dockerfile$/),
  of('Lua', ['lua'], () => import('@codemirror/legacy-modes/mode/lua').then(m => legacy(m.lua))),
  of('Perl', ['pl'], () => import('@codemirror/legacy-modes/mode/perl').then(m => legacy(m.perl))),
  of('PowerShell', ['ps1', 'psm1'], () => import('@codemirror/legacy-modes/mode/powershell').then(m => legacy(m.powerShell))),
  of('Properties', ['properties', 'ini', 'cfg', 'conf', 'env', 'reg', 'editorconfig', 'gitattributes', 'gitignore'],
    () => import('@codemirror/legacy-modes/mode/properties').then(m => legacy(m.properties))),
  of('R', ['r'], () => import('@codemirror/legacy-modes/mode/r').then(m => legacy(m.r))),
  of('Ruby', ['rb'], () => import('@codemirror/legacy-modes/mode/ruby').then(m => legacy(m.ruby))),
  of('Shell', ['sh', 'bash'], () => import('@codemirror/legacy-modes/mode/shell').then(m => legacy(m.shell))),
  of('Swift', ['swift'], () => import('@codemirror/legacy-modes/mode/swift').then(m => legacy(m.swift))),
  of('LaTeX', ['tex'], () => import('@codemirror/legacy-modes/mode/stex').then(m => legacy(m.stex))),
  of('TOML', ['toml'], () => import('@codemirror/legacy-modes/mode/toml').then(m => legacy(m.toml))),
];
