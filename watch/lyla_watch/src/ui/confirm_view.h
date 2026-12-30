#pragma once
#include <string>

/// Something Lyla wants a yes or no to, over everything else. `onAnswer` gets true for Confirm.
void confirmBegin(void (*onAnswer)(bool accepted));
/// Shows `text`, or closes when `id` is empty. When it isn't `whole` it can only be declined here.
/// When it doesn't fit, Confirm appears once it has been scrolled to its end.
void confirmShow(const std::string& id, const std::string& text, bool whole);
/// Whether Confirm can be pressed now.
bool confirmOffered();
