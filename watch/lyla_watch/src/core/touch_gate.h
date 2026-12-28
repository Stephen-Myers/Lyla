#pragma once

/// After the screen went off, ignores touch until every finger has been lifted once.
class TouchGate {
 public:
  void close() { open_ = false; }
  /// Whether this reading counts as a touch.
  bool pass(bool finger) {
    if (!finger) open_ = true;
    return finger && open_;
  }

 private:
  bool open_ = true;
};
