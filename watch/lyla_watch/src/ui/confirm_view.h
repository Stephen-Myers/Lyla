#pragma once
#include <string>

/// Something Lyla wants a yes or no to, over everything else. `onAnswer` gets true for Confirm.
void confirmBegin(void (*onAnswer)(bool accepted));
/// Shows `text`, or closes when `id` is empty. When it isn't `whole` it can only be declined here.
void confirmShow(const std::string& id, const std::string& text, bool whole);
