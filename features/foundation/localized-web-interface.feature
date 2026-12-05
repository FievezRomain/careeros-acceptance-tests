@BR-ACC-006
Feature: Choose the CareerOS web interface language
  A person can use the complete product-authored interface in English or French and keep that
  choice for the next visit in the same browser.

  Scenario: A person switches the interface from English to French
    Given the CareerOS web interface is displayed in English
    When the person selects French from the language control
    Then product navigation and page content are displayed in French
    And the document language is French
    And the French preference is restored on the next visit
