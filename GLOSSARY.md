# LogParse

A log inspection and analysis tool for embedded vehicle devices. Logs are collected from cloud providers and parsed from a compact encoded text format into structured records for display and AI-agent consumption.

## Language

### Device Identity

**SN (Serial Number)**:
A 15-character alphanumeric identifier uniquely assigned to a device. The primary key for all log queries.
_Avoid_: Device ID, serial, device serial

**VIN (Vehicle Identification Number)**:
A 17-character vehicle identifier. Resolved to an SN by querying cloud provider metadata; never used as a direct search key.
_Avoid_: Vehicle ID, car ID

### Log Content

**Log Line**:
A single whitespace-separated entry embedded in FG_log_0 content, encoding one event emitted by the device. Fields in order: Log Timestamp, Subsystem code, Event ID, type code, param count, params.
_Avoid_: Log entry, log record (before formatting), log event

**Record**:
A Log Line after parsing and formatting: `{ time, eventId, source, message }`. The unit of output from the parse pipeline and the CLI.
_Avoid_: Event, log entry, log event

**FG_log_0**:
The field in a cloud log packet that holds packed Log Line text. One cloud packet carries one FG_log_0 value; that value may contain multiple Log Lines separated by newlines.
_Avoid_: Log payload, log body

**Event ID**:
A numeric identifier classifying what happened in a Log Line. The key into the Dictionary.
_Avoid_: Event type, event code

**Subsystem**:
The device-side component that emitted a Log Line: MCU (code 0), BLE (code 1), or LTE (code 6). Encoded as a numeric code in the Log Line; decoded to a name in the Record's `source` field.
_Avoid_: Source (overloaded — `source` in code names this concept but the word also appears as the `--source` CLI flag for Cloud Provider selection)

**Param Type**:
The encoding scheme for parameters in a Log Line. One of: `int` (signed decimal), `str` (verbatim string), `array` (hex byte pairs), `none` (no parameters).
_Avoid_: Type code, param encoding

**Log Timestamp**:
The device-side Unix epoch seconds value in field 0 of a Log Line, converted to a formatted UTC-offset time string in the Record.
_Avoid_: Timestamp (without qualifier — ambiguous with Receive Time)

**Receive Time**:
The cloud-side Unix epoch seconds value recording when a log packet arrived at the Cloud Provider. Used for monthly online-status tracking and times-only queries. Distinct from the Log Timestamp.
_Avoid_: Cloud timestamp, arrival time

### Reference Data

**Dictionary**:
The `event_trace.csv` file, loaded at startup into a map from Event ID to `{ paramCount, paramType, description }`. Used by the formatter to produce human-readable messages.
_Avoid_: Event map, CSV, event table

### Infrastructure

**Cloud Provider**:
One of Aliyun SLS or Tencent CLS — the external service from which device logs are fetched. Selected with `--source aliyun|tencent|both`.
_Avoid_: Source (overloaded — see Subsystem), backend, cloud service

**Download Cache**:
The `downloads/raw_<SN>.json` file written by `query.py` after a successful cloud fetch. Contains the raw merged cloud records before parsing. One file per SN; a re-fetch overwrites it.
_Avoid_: Raw file, download, cached log
