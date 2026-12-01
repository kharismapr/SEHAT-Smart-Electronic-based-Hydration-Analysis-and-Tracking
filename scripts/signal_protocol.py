"""Parse actual per-sample ESP32 telemetry; no waveform synthesis or interpolation."""
import math
import re
import time
import uuid


def parse_signal_line(line):
    # SIG,sequence,device_ms,IR_count,GSR_uS,recording_active
    parts = line.split(',')
    if len(parts) != 6 or parts[0] != 'SIG':
        return None
    try:
        seq, device_ms = int(parts[1]), int(parts[2])
        ir = None if parts[3] == 'null' else int(parts[3])
        gsr = None if parts[4] == 'null' else float(parts[4])
        if not (0 <= seq <= 0xffffffff and 0 <= device_ms <= 0xffffffff):
            return None
        if ir is not None and not 0 < ir < 0x3ffff:
            return None
        if gsr is not None and (not math.isfinite(gsr) or gsr <= 0):
            return None
        if parts[5] not in ('0', '1'):
            return None
        return {'seq': seq, 'ms': device_ms, 'ir': ir, 'gsr': gsr, 'active': parts[5] == '1'}
    except (ValueError, OverflowError):
        return None


def parse_live_signal_line(line):
    """Read one actual IR/GSR pair from the slower firmware's live serial line."""
    prefix = re.match(r'^(?:\[Live Stream\]\s*|LIVE\s*\|\s*)', line, re.IGNORECASE)
    if not prefix:
        return None
    fields = {}
    for part in line[prefix.end():].split('|'):
        match = re.fullmatch(r'\s*(IR|GSR(?:_us)?|Active)\s*[:=]\s*(.*?)\s*', part, re.IGNORECASE)
        if match:
            fields[match[1].lower()] = match[2]
    try:
        ir_text = fields['ir']
        gsr_text = re.sub(r'\s*(?:uS|µS|μS)$', '', fields.get('gsr', fields.get('gsr_us', '')), flags=re.IGNORECASE)
        active = fields['active']
        ir = None if ir_text.lower() == 'null' else int(ir_text)
        gsr = None if gsr_text.lower() == 'null' else float(gsr_text)
        if ir is not None and not 0 <= ir < 0x3ffff:
            return None
        if gsr is not None and (not math.isfinite(gsr) or gsr < 0):
            return None
        if active not in ('0', '1'):
            return None
        return {'ir': ir or None, 'gsr': gsr or None, 'active': active == '1'}
    except (KeyError, ValueError, OverflowError):
        return None


class SignalStream:
    """Prefer raw SIG samples; otherwise retain each actual live serial reading."""

    def __init__(self):
        self.reset()

    def reset(self):
        self.stream_id = uuid.uuid4().hex
        self.samples = []
        self.source = None
        self.sample_period_ms = 20
        self.last_raw_at = None
        self.last_sequence = -1

    def add_line(self, line, now_ms=None):
        now_ms = time.monotonic_ns() // 1_000_000 if now_ms is None else now_ms
        sample = parse_signal_line(line)
        if sample is not None:
            if self.source != 'raw' or sample['seq'] <= self.last_sequence:
                self.reset()
            self.source = 'raw'
            self.sample_period_ms = 20
            self.last_raw_at = now_ms
        else:
            sample = parse_live_signal_line(line)
            if sample is None or (self.last_raw_at is not None and now_ms - self.last_raw_at < 2000):
                return False
            if self.source != 'live':
                self.reset()
            self.source = 'live'
            self.sample_period_ms = 250
            # Old firmware has no sample clock/sequence: timestamp its serial arrival.
            sample = {'seq': (self.last_sequence + 1) & 0xffffffff, 'ms': now_ms & 0xffffffff, **sample}
            if sample['seq'] <= self.last_sequence:
                self.reset()
                self.source = 'live'
                self.sample_period_ms = 250
        self.last_sequence = sample['seq']
        self.samples.append(sample)
        self.samples = self.samples[-256:]
        return True
