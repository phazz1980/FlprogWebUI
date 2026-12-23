import type { TagVar } from './crab';

// Opt-in USB protocol; ASCII commands / framed replies, no unsolicited traffic.
export type UsbMode = 'off' | 'alongside' | 'only';
export function usbSignature(vars: TagVar[]): string {
  const contract = JSON.stringify(vars.map(v => [v.ident, v.tag.name, v.ctype, v.writable, v.outputOnly]));
  let hash = 2166136261;
  for (let i=0; i<contract.length; i++) hash = Math.imul(hash ^ contract.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(16).padStart(8, '0');
}
export function usbCode(vars: TagVar[], stateEntries: string, signature: string, configOnBoard: boolean): string {
  const writes = vars.filter(v => v.writable).map(v => {
    const target = v.outputOnly ? v.ident : v.ident + '_out';
    const parse = v.ctype === 'bool' ? 'if (strcmp(value, "1") && strcmp(value, "0")) return false; ' + target + ' = value[0] == \'1\';'
      : v.ctype === 'int' ? 'char *end; errno = 0; long n = strtol(value, &end, 10); if (errno || end == value || *end || n < INT_MIN || n > INT_MAX) return false; ' + target + ' = (int)n;'
      : v.ctype === 'float' ? 'char *end; errno = 0; float n = (float)strtod(value, &end); if (errno || end == value || *end || !isfinite(n)) return false; ' + target + ' = n;'
      : target + ' = value;';
    return '  if (strcmp(name, "' + v.ident + '") == 0) { ' + parse + ' return true; }';
  }).join('\n');
  const state = stateEntries.replace(/server->print/g, 'Serial.print').replace(/printJsonStr\(server,\s*/g, '_usbJson(');
  const code = `

static void _usbReply(const char *seq, const char *status) {
  Serial.print("FWUI1 "); Serial.print(seq); Serial.print(' '); Serial.print(status); Serial.print(' ');
}
static void _usbHex(uint8_t value) {
  const char hex[] = "0123456789abcdef";
  Serial.write((uint8_t)hex[value >> 4]); Serial.write((uint8_t)hex[value & 15]);
}
static int _usbNibble(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  return -1;
}
static bool _usbDecode(char *value) {
  if (!strcmp(value, "-")) { value[0] = 0; return true; }
  size_t len = strlen(value);
  if (!len || len > 512 || len % 2) return false;
  for (size_t i = 0; i < len; i += 2) {
    int hi = _usbNibble(value[i]), lo = _usbNibble(value[i + 1]);
    if (hi < 0 || lo < 0 || (hi == 0 && lo == 0)) return false;
    value[i / 2] = (char)((hi << 4) | lo);
  }
  value[len / 2] = 0; return true;
}
static void _usbJson(const String &value) {
  Serial.write((uint8_t)'"');
  for (size_t i = 0; i < value.length(); i++) {
    uint8_t c = (uint8_t)value[i];
    if (c == '"' || c == '\\\\') { Serial.write((uint8_t)'\\\\'); Serial.write(c); }
    else if (c < 0x20) { Serial.print("\\\\u00"); _usbHex(c); }
    else Serial.write(c);
  }
  Serial.write((uint8_t)'"');
}
static bool _usbSet(const char *name, const char *value) {
${writes}
  return false;
}
static void _usbHandle(char *line) {
  if (strncmp(line, "FWUI1 ", 6)) return;
  char *seq = line + 6;
  char *command = strchr(seq, ' ');
  if (!command) return;
  *command++ = 0;
  if (!*seq || strlen(seq) > 10 || strspn(seq, "0123456789") != strlen(seq)) return;
  if (!strcmp(command, "PING")) {
    _usbReply(seq, "OK"); Serial.println("FLPROG ${signature}"); return;
  }
  if (!strncmp(command, "CONFIG ", 7)) {
    char *offsetText = command + 7;
    char *end; errno = 0;
    unsigned long offset = strtoul(offsetText, &end, 10);
    const size_t total = sizeof(config_json) - 1;
    if (errno || end == offsetText || *end || offset >= total || *offsetText == '-') {
      _usbReply(seq,"ERR"); Serial.println("offset"); return;
    }
    size_t count = total - offset;
    if (count > 192) count = 192;
    size_t endAt = offset + count;
    _usbReply(seq,"OK"); Serial.print(offset); Serial.print(' '); Serial.print(total); Serial.print(' ');
    for (size_t i = offset; i < endAt; i++) _usbHex(pgm_read_byte(config_json + i));
    Serial.println(); return;
  }
  if (!strcmp(command, "STATE")) {
    _usbReply(seq, "OK");
${state}
    Serial.println("}"); return;
  }
  if (!strncmp(command,"SET ",4)) {
    char *name = command + 4;
    char *value = strchr(name, ' ');
    if (value) { *value++ = 0; if (*name && _usbDecode(value) && _usbSet(name,value)) {
      _usbReply(seq,"OK"); Serial.println("set"); return;
    } }
    _usbReply(seq,"ERR"); Serial.println("invalid or read-only tag"); return;
  }
  _usbReply(seq,"ERR"); Serial.println("command");
}
void _usbLoop() {
  #if defined(__AVR__)
  static char _usbLine[256];
  #else
  static char _usbLine[700];
  #endif
  static uint16_t _usbUsed = 0;
  static bool _usbDrop = false;
  // Limit input processing per PLC scan, discard an entire oversized line.
  for (uint8_t i = 0; i < 64 && Serial.available(); i++) {
    int c = Serial.read();
    if (c < 0) return;
    if (c == '\\n') {
      if (!_usbDrop) { _usbLine[_usbUsed] = 0; _usbHandle(_usbLine); }
      else {
        _usbLine[_usbUsed] = 0;
        if (!strncmp(_usbLine, "FWUI1 ", 6)) {
          char *seq = _usbLine + 6; char *space = strchr(seq, ' ');
          if (space) { *space = 0; if (*seq && strlen(seq) <= 10 && strspn(seq,"0123456789") == strlen(seq)) {
            _usbReply(seq,"ERR"); Serial.println("line too long");
          } }
        }
      }
      _usbUsed = 0; _usbDrop = false; return;
    }
    if (c == '\\r') continue;
    if (_usbUsed < sizeof(_usbLine) - 1 && !_usbDrop) _usbLine[_usbUsed++] = (char)c;
    else _usbDrop = true;
  }
}
`;
  return configOnBoard ? code : code.replace(/ {2}if \(!strncmp\(command, "CONFIG ", 7\)\) \{[\s\S]*?\n {2}\}/, '  if (!strncmp(command,"CONFIG ",7)) { _usbReply(seq,"ERR"); Serial.println("panel file required"); return; }');
}
